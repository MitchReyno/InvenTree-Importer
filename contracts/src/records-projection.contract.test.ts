import { EMPTY_CAPTURE } from './testing/index.ts'
import { DEFAULT_DECISION_SETTINGS } from './agents.ts'
import { assert, test } from 'vitest'
import {
  projectRecords,
  validate,
  type BatchRecordDto,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
  type InventoryPartSpecDto,
  type ProcessingSnapshotDto,
  type RecordSourcesDto,
} from './index.ts'

const context = '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03'
const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

type Model =
  'category' | 'parameter_template' | 'category_parameter' | 'company' | 'part' | 'location'
const observation = (n: number, model: Model, pk: string, label: string, mapping?: object) => ({
  id: id(n),
  model,
  pk,
  ...(mapping ? { mapping } : {}),
  target_context_id: context,
  label,
  observed_at: '2026-11-06T00:00:00.000Z',
})
const observations = [
  observation(901, 'category', '81', 'Resistors', { kind: 'category' }),
  observation(903, 'parameter_template', '201', 'Resistance', {
    kind: 'parameter_template',
    model_type: 'part.part',
    enabled: true,
  }),
  observation(905, 'category_parameter', '301', 'Resistors · Resistance', {
    kind: 'category_parameter',
    category_id: '81',
    template_id: '201',
  }),
  observation(909, 'company', '12', 'Yageo', {
    kind: 'company',
    manufacturer: true,
    supplier: true,
  }),
  observation(912, 'part', '29', 'Existing Part 29'),
  observation(913, 'location', '43', 'Bin 43'),
]
const ref = <M extends Model>(n: number, model: M) => {
  const found = observations.find((item) => item.id === id(n))!
  return { observation_id: found.id, target_context_id: context, model, pk: found.pk }
}

const partA = id(10)
const partB = id(11)
const partC = id(12)
const partD = id(13)

const specA: InventoryPartSpecDto = {
  name: 'Carbon film resistor',
  category: ref(901, 'category'),
  parameters: [
    {
      template: ref(903, 'parameter_template'),
      category_mapping: ref(905, 'category_parameter'),
      value: '4.7 kΩ',
    },
  ],
  manufacturer: { company: ref(909, 'company'), mpn: 'CF-47' },
  supplier: { company: ref(909, 'company'), sku: 'S-47' },
  tags: ['SMD'],
}
const specB: InventoryPartSpecDto = {
  name: 'Metal film resistor',
  category: ref(901, 'category'),
  parameters: [],
  manufacturer: null,
  supplier: { company: ref(909, 'company'), sku: 'S-10' },
  tags: ['SMD', 'Bin 4'],
}

const lot = (
  n: number,
  part: string | null,
  location: CaptureSnapshotDto['lots'][number]['location'],
  retired = false,
) => ({
  id: id(100 + n),
  label: `Lot ${n}`,
  revision: '1',
  contribution_key: id(200 + n),
  part_subject_id: part,
  quantity: { mode: 'set' as const, value: String(n) },
  location,
  ...(retired ? { retired: true as const } : {}),
})
const inBin = { mode: 'set' as const, value: ref(913, 'location') }
const inherit = { mode: 'inherit' as const }

const capture = {
  ...EMPTY_CAPTURE,
  id: id(1),
  revision: '7',
  target_context_id: context,
  defaults: { location: { mode: 'unset' } },
  notes: [],
  parts: [
    { id: partA, label: 'A', revision: '1', choice: { mode: 'create', spec: specA } },
    { id: partB, label: 'B', revision: '1', choice: { mode: 'create', spec: specB } },
    { id: partC, label: 'Unknown resistor', revision: '1', choice: { mode: 'unset' } },
    {
      id: partD,
      label: 'Stocked part',
      revision: '1',
      choice: { mode: 'set', value: ref(912, 'part') },
    },
  ],
  lots: [
    lot(1, partA, inBin),
    lot(2, partA, inherit),
    lot(3, partB, inBin),
    lot(4, partC, inBin),
    lot(5, partD, inBin),
    lot(6, partA, inBin, true),
  ],
  observations,
} as unknown as CaptureSnapshotDto

const proposal = (n: number, value: object) => ({ id: id(n), message_id: id(n + 1), value })
const noteSource = { kind: 'note', note_id: id(800), text_sha256: 'a'.repeat(64) }
/** What every value a step gives carries, unless the test says otherwise. */
const sourced = { sources: [noteSource], confidence: 'high' }
/** A lot of each Part, as Research works on lots. */
const lotOf: Record<string, string> = {
  [partA]: id(101),
  [partB]: id(103),
  [partC]: id(104),
  [partD]: id(105),
}
/** What Research gave a lot's Part; null leaves a value out. */
type Catalogue = Record<string, unknown>

/** A `research/1` output about the Part's lot, resting on the note. */
function researched(partId: string, summary: string, catalogue: Catalogue) {
  const given = Object.fromEntries(
    Object.entries(catalogue).filter(
      ([, value]) => value !== null && !(Array.isArray(value) && value.length === 0),
    ),
  )
  const value = {
    schema_version: 'research/1',
    subject_id: lotOf[partId],
    summary,
    sources: [noteSource],
    relies_on: { fields: ['research'], sources: [noteSource] },
    ...given,
  }
  validate('StageProposal', value)
  return value
}

// TODO(#1447): no output fills tags, a supplier, `required_missing` or `not_reused`.
/** An output with values the projection reads and no step can give, so no contract covers it. */
function unfilled(lotId: string, summary: string, catalogue: Catalogue | null, tags?: string[]) {
  if (catalogue) {
    validate('CatalogueProposal', catalogue)
  }
  return {
    schema_version: 'unfilled',
    subject_id: lotId,
    summary,
    sources: [noteSource],
    relies_on: { fields: ['research'], sources: [noteSource] },
    ...(tags ? { tags } : {}),
    ...(catalogue ? { catalogue } : {}),
  }
}

const partACatalogue: Catalogue = {
  category: { choice: 'existing', reference: ref(901, 'category'), ...sourced },
  parameters: [],
  manufacturer: {
    company: { choice: 'existing', reference: ref(909, 'company'), ...sourced },
    mpn: 'CF-47',
    ...sourced,
  },
  supplier: null,
  description: null,
}

/** Research's one job about Part A's lot, holding the output given. */
const partAJob = (value: object) =>
  ({
    jobs: [
      {
        id: id(700),
        subject_id: lotOf[partA],
        stage: 'research',
        proposals: [proposal(710, value)],
        questions: [],
      },
    ],
  }) as unknown as ProcessingSnapshotDto
const summaryA = 'Yageo carbon film resistor.'
const partAProcessing = (catalogue: Catalogue) => partAJob(researched(partA, summaryA, catalogue))
const partAUnfilled = (catalogue: Catalogue, tags?: string[]) =>
  partAJob(unfilled(lotOf[partA], summaryA, catalogue, tags))
const processing = partAUnfilled(partACatalogue, ['SMD'])

const of = (records: BatchRecordDto[], type: BatchRecordDto['type']) =>
  records.filter((record) => record.type === type)

test('records come from capture state and validate against the contract', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: undefined,
    lotGroups: null,
  })
  validate('BatchRecords', result)
  assert.strictEqual(result.batch_id, id(1))
  assert.strictEqual(result.revision, '7')

  assert.deepEqual(
    of(result.records, 'part').map((record) => [record.label, record.state, record.lot_ids]),
    [
      ['Carbon film resistor', 'new', [id(101), id(102)]],
      ['Metal film resistor', 'new', [id(103)]],
      ['Unknown resistor', 'choose', [id(104)]],
      ['Existing Part 29', 'exists', [id(105)]],
    ],
  )
  const undecided = of(result.records, 'part')[2]
  assert.strictEqual(undecided.decision?.code, 'part_choice_required')
  assert.strictEqual(undecided.target, null)

  const [category] = of(result.records, 'category')
  assert.strictEqual(category.state, 'exists')
  assert.strictEqual(category.label, 'Resistors')
  assert.deepEqual(category.part_ids, [partA, partB])

  assert.deepEqual(
    of(result.records, 'company').map((record) => [record.key, record.state, record.part_ids]),
    [
      ['company:manufacturer:12', 'exists', [partA]],
      ['company:supplier:12', 'exists', [partA, partB]],
    ],
  )
  assert.deepEqual(of(result.records, 'company')[1].target, {
    kind: 'company',
    role: 'supplier',
    pk: '12',
  })
  assert.deepEqual(
    of(result.records, 'supplier_part').map((record) => record.fields.map((f) => f.value)),
    [
      ['Yageo', 'S-47'],
      ['Yageo', 'S-10'],
    ],
  )
  assert.deepEqual(
    of(result.records, 'parameter').map((record) => [record.label, record.target]),
    [['Resistance: 4.7 kΩ', { kind: 'parameter', part_subject_id: partA, template_pk: '201' }]],
  )
  assert.deepEqual(
    of(result.records, 'tag').map((record) => [record.label, record.part_ids]),
    [
      ['Bin 4', [partB]],
      ['SMD', [partA, partB]],
    ],
  )
})

test('before structured proposals exist nothing is proposed new or unsupported', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: undefined,
    lotGroups: null,
  })
  assert.ok(result.records.every((record) => record.state !== 'unsupported'))
  assert.ok(
    result.records.every((record) =>
      record.fields.every((field) => field.origin.kind === 'operator'),
    ),
  )
})

test('stock items and locations follow active lots; a lot with no location needs a decision', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: undefined,
    lotGroups: null,
  })
  assert.deepEqual(
    of(result.records, 'stock_item').map((record) => record.label),
    ['Lot 1', 'Lot 2', 'Lot 3', 'Lot 4', 'Lot 5'],
  )
  assert.deepEqual(
    of(result.records, 'location').map((record) => [record.label, record.state, record.lot_ids]),
    [
      ['Bin 43', 'exists', [id(101), id(103), id(104), id(105)]],
      ['No location', 'choose', [id(102)]],
    ],
  )
  assert.strictEqual(of(result.records, 'location')[1].decision?.code, 'location_required')
})

test('an excluded lot has no records; a Part only it used is left out too', () => {
  const excluded = {
    ...capture,
    lots: capture.lots.map((item) =>
      item.id === id(103) || item.id === id(102)
        ? { ...item, excluded: { reason: 'Damaged', at: '2026-11-08T05:00:00.000Z' } }
        : item,
    ),
  } as CaptureSnapshotDto
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: excluded,
    processing: undefined,
    lotGroups: null,
  })
  assert.deepEqual(
    of(result.records, 'stock_item').map((record) => record.label),
    ['Lot 1', 'Lot 4', 'Lot 5'],
  )
  // Part B's only lot is excluded, so neither it nor its own records are listed.
  assert.strictEqual(
    result.records.some(
      (record) => record.part_ids.includes(partB) && record.part_ids.length === 1,
    ),
    false,
  )
  assert.strictEqual(
    result.records.some((record) => record.key === `part:${partB}`),
    false,
  )
  // Part A keeps Lot 1 alone.
  const partLots = of(result.records, 'part').map((record) => record.lot_ids)
  assert.strictEqual(
    partLots.some((lots) => lots.includes(id(103))),
    false,
  )
  assert.ok(partLots.some((lots) => lots.length === 1 && lots[0] === id(101)))
})

/** Settings whose Default location is a new-location draft, as the server records them. */
const draftSettings = (draftId: string) => ({
  value: {
    supplier: { absent: false, selection: { mode: 'unset' } },
    order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
    shared_tags: { manual: [], auto: false },
  },
  default_location_draft: draftId,
  version: '1',
  actor_id: id(2),
  created_at: '2026-11-30T00:00:00.000Z',
})

test('a lot taking a new default location draft is placed under that draft, not a decision', () => {
  const draftId = id(950)
  const withDraft = {
    ...capture,
    settings_intent: draftSettings(draftId),
    reference_drafts: [
      {
        draft_id: draftId,
        kind: 'location',
        value: { name: 'Shelf B', description: '', parent: null },
      },
    ],
  } as unknown as CaptureSnapshotDto
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: withDraft,
    processing: undefined,
    lotGroups: null,
  })
  assert.deepEqual(
    of(result.records, 'location').map((record) => [record.label, record.state, record.lot_ids]),
    [
      ['Bin 43', 'exists', [id(101), id(103), id(104), id(105)]],
      ['Shelf B', 'new', [id(102)]],
    ],
  )
  assert.deepEqual(
    result.counts.find((item) => item.type === 'location'),
    { type: 'location', new: 1, existing: 1, decide: 0 },
  )
})

test('a new default location whose parent is no longer observed needs a decision', () => {
  const draftId = id(950)
  const withDraft = {
    ...capture,
    settings_intent: draftSettings(draftId),
    reference_drafts: [
      {
        draft_id: draftId,
        kind: 'location',
        value: {
          name: 'Shelf B',
          description: '',
          parent: {
            observation_id: id(999),
            target_context_id: context,
            model: 'location',
            pk: '44',
          },
        },
      },
    ],
  } as unknown as CaptureSnapshotDto
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: withDraft,
    processing: undefined,
    lotGroups: null,
  })
  const draft = of(result.records, 'location').find((record) => record.label === 'Shelf B')
  assert.strictEqual(draft?.state, 'choose')
  assert.strictEqual(draft?.decision?.code, 'location_draft_parent_invalid')
  assert.deepEqual(
    result.counts.find((item) => item.type === 'location'),
    { type: 'location', new: 0, existing: 1, decide: 1 },
  )
})

test('a stock item with no exact quantity needs a decision', () => {
  const unsetQuantity = {
    ...capture,
    lots: capture.lots.map((item) =>
      item.id === id(102) ? { ...item, quantity: { mode: 'inherit' } } : item,
    ),
  } as unknown as CaptureSnapshotDto
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: unsetQuantity,
    processing: undefined,
    lotGroups: null,
  })
  const item = of(result.records, 'stock_item').find((record) => record.label === 'Lot 2')
  assert.strictEqual(item?.state, 'choose')
  assert.strictEqual(item?.decision?.code, 'quantity_required')
  assert.strictEqual(of(result.records, 'stock_item')[0].state, 'new')
})

test('a lot with no Part needs one, ahead of its quantity', () => {
  const noPart = {
    ...capture,
    lots: capture.lots.map((item) =>
      item.id === id(102) ? { ...item, part_subject_id: null, quantity: { mode: 'unset' } } : item,
    ),
  } as unknown as CaptureSnapshotDto
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: noPart,
    processing: undefined,
    lotGroups: null,
  })
  const item = of(result.records, 'stock_item').find((record) => record.label === 'Lot 2')
  assert.strictEqual(item?.state, 'choose')
  assert.strictEqual(item?.decision?.code, 'part_choice_required')
})

test('locations waiting on evidence groups are a decision with a reason', () => {
  const grouped = {
    ...capture,
    group_locations: [{ group_id: id(960), version: '1', location: inBin }],
  } as unknown as CaptureSnapshotDto
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: grouped,
    processing: undefined,
    lotGroups: null,
  })
  const waiting = of(result.records, 'location').find(
    (record) => record.key === 'location:unavailable',
  )
  assert.strictEqual(waiting?.state, 'choose')
  assert.strictEqual(waiting?.decision?.code, 'location_groups_unavailable')
})

test('an AI lot given no quantity shows its estimate and needs it accepted', () => {
  const estimated = {
    ...capture,
    defaults: { location: { mode: 'unset' } },
    lots: capture.lots.map((item) =>
      item.id === id(102)
        ? { ...item, quantity: { mode: 'inherit' }, origin: 'agent', estimated_quantity: '12' }
        : item,
    ),
  } as unknown as CaptureSnapshotDto
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: estimated,
    processing: undefined,
    lotGroups: null,
  })
  const item = of(result.records, 'stock_item').find((record) => record.label === 'Lot 2')
  assert.strictEqual(item?.state, 'choose')
  assert.strictEqual(item?.decision?.code, 'quantity_required')
  assert.deepEqual(item?.fields, [
    { name: 'quantity', value: '12', origin: { kind: 'estimate', step: 'examine' } },
  ])
  validate('BatchRecords', result)
})

test('an AI lot with no estimate asks for an exact quantity, not to accept one', () => {
  const unestimated = {
    ...capture,
    defaults: { location: { mode: 'unset' } },
    lots: capture.lots.map((item) =>
      item.id === id(102) ? { ...item, quantity: { mode: 'inherit' }, origin: 'agent' } : item,
    ),
  } as unknown as CaptureSnapshotDto
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: unestimated,
    processing: undefined,
    lotGroups: null,
  })
  const item = of(result.records, 'stock_item').find((record) => record.label === 'Lot 2')
  assert.strictEqual(item?.decision?.detail, 'Set an exact quantity for this lot.')
  assert.deepEqual(item?.fields, [{ name: 'quantity', value: null, origin: { kind: 'operator' } }])
})

test('a lot whose Part is missing names no Part', () => {
  const missing = {
    ...capture,
    lots: capture.lots.map((item) =>
      item.id === id(102) ? { ...item, part_subject_id: id(99) } : item,
    ),
  } as unknown as CaptureSnapshotDto
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: missing,
    processing: undefined,
    lotGroups: null,
  })
  const item = of(result.records, 'stock_item').find((record) => record.label === 'Lot 2')
  assert.strictEqual(item?.decision?.code, 'part_choice_required')
  assert.deepEqual(item?.part_ids, [])
})

test('each type counts new, existing and to-decide records', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: undefined,
    lotGroups: null,
  })
  assert.deepEqual(
    result.counts.find((item) => item.type === 'part'),
    { type: 'part', new: 2, existing: 1, decide: 1 },
  )
  assert.deepEqual(
    result.counts.find((item) => item.type === 'location'),
    { type: 'location', new: 0, existing: 1, decide: 1 },
  )
})

test('a field still matching the latest proposal shows the step that proposed it', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing,
    lotGroups: null,
  })
  const part = of(result.records, 'part')[0]
  const origin = (name: string) => part.fields.find((field) => field.name === name)?.origin
  assert.deepEqual(origin('category'), {
    kind: 'step',
    step: 'research',
    proposal_id: id(710),
    confidence: 'high',
    sources: {
      count: 1,
      kinds: [{ kind: 'note', count: 1 }],
      entries: [{ kind: 'note', note_id: id(800) }],
      conflict: false,
      conflicting: 0,
      others: [],
    },
  })
  assert.deepEqual(origin('tags'), { kind: 'step', step: 'research', proposal_id: id(710) })
  assert.deepEqual(origin('name'), { kind: 'operator' })
  const manufacturer = of(result.records, 'manufacturer_part')[0]
  assert.deepEqual(
    manufacturer.fields.map((field) => [field.name, field.origin.kind]),
    [
      ['company', 'step'],
      ['mpn', 'step'],
    ],
  )
  // Part B's tags were never proposed.
  const partBRecord = of(result.records, 'part')[1]
  assert.deepEqual(partBRecord.fields.find((field) => field.name === 'tags')?.origin, {
    kind: 'operator',
  })
})

test('long names, codes and values still give labels within the contract', () => {
  const long = 'x'.repeat(256)
  const spec = {
    ...specA,
    name: long,
    manufacturer: { company: ref(909, 'company'), mpn: long },
    supplier: { company: ref(909, 'company'), sku: long },
    parameters: [{ ...specA.parameters[0], value: long }],
  }
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: {
      ...capture,
      parts: [{ ...capture.parts[0], choice: { mode: 'create', spec } }],
    } as CaptureSnapshotDto,
    processing: undefined,
    lotGroups: null,
  })
  validate('BatchRecords', result)
  assert.ok(result.records.every((record) => record.label.length <= 256))
})

test('a Part whose choice was cleared needs a decision', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: {
      ...capture,
      parts: [{ ...capture.parts[2], choice: { mode: 'clear' } }],
    } as CaptureSnapshotDto,
    processing: undefined,
    lotGroups: null,
  })
  assert.strictEqual(result.records.find((record) => record.type === 'part')?.state, 'choose')
})

test('a field shows the step of any proposal it still matches, whatever their order', () => {
  const later = {
    ...processing.jobs[0],
    proposals: [
      processing.jobs[0].proposals[0],
      proposal(720, unfilled(lotOf[partA], 'Earlier tags only.', null, ['THT'])),
    ],
  }
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: { ...processing, jobs: [later] } as ProcessingSnapshotDto,
    lotGroups: null,
  })
  const part = of(result.records, 'part')[0]
  assert.strictEqual(part.fields.find((field) => field.name === 'tags')?.origin.kind, 'step')
  assert.strictEqual(part.fields.find((field) => field.name === 'category')?.origin.kind, 'step')
})

test('a batch at the subject limit with every Part full stays within the contract', () => {
  const parameter = specA.parameters[0]
  // Every Part has its own category, companies, templates and tags, so nothing is shared.
  const parts = Array.from({ length: 100 }, (_, n) => ({
    id: id(3000 + n),
    label: `P${n}`,
    revision: '1',
    choice: {
      mode: 'create',
      spec: {
        ...specA,
        name: `Part ${n}`,
        category: { ...specA.category, pk: String(500 + n) },
        manufacturer: { company: { ...ref(909, 'company'), pk: String(2000 + n) }, mpn: 'M' },
        supplier: { company: { ...ref(909, 'company'), pk: String(3000 + n) }, sku: 'S' },
        parameters: Array.from({ length: 32 }, (_, k) => ({
          ...parameter,
          template: { ...parameter.template, pk: String(10000 + n * 32 + k) },
        })),
        tags: Array.from({ length: 32 }, (_, k) => `Tag ${n}-${k}`),
      },
    },
  }))
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: { ...capture, parts, lots: [] } as unknown as CaptureSnapshotDto,
    processing: undefined,
    lotGroups: null,
  })
  assert.strictEqual(result.records.length, 10200)
  validate('BatchRecords', result)
})

test('a stock item whose lot was given no quantity shows none', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: {
      ...capture,
      defaults: { location: { mode: 'unset' } },
      lots: [{ ...capture.lots[0], quantity: { mode: 'inherit' } }],
    } as unknown as CaptureSnapshotDto,
    processing: undefined,
    lotGroups: null,
  })
  const stock = result.records.find((record) => record.type === 'stock_item')!
  assert.isNull(stock.fields.find((field) => field.name === 'quantity')!.value)
})

test('a Part’s field also shows the step when a proposal about one of its lots matches', () => {
  const lotProposal = {
    ...processing.jobs[0],
    // The Examine lead has no subject; its proposal names the lot.
    subject_id: null,
    stage: 'examine',
    proposals: [
      proposal(
        730,
        unfilled(id(103), 'Lot 3 looks like an SMD part in bin 4.', null, ['SMD', 'Bin 4']),
      ),
    ],
  }
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: { ...processing, jobs: [lotProposal] } as ProcessingSnapshotDto,
    lotGroups: null,
  })
  // Lot 3 belongs to Part B, whose tags are exactly the proposed ones.
  const partB = of(result.records, 'part')[1]
  assert.deepEqual(partB.fields.find((field) => field.name === 'tags')?.origin, {
    kind: 'step',
    step: 'examine',
    proposal_id: id(730),
  })
})

const proposedNew = (name: string, reason: string) => ({
  choice: 'proposed_new',
  name,
  reason,
  ...sourced,
})

function catalogueJob(partId: string, catalogue: Catalogue, extra: object = {}) {
  const summary = 'Thin-film resistor.'
  const none = {
    category: null,
    parameters: [],
    manufacturer: null,
    supplier: null,
    description: null,
  }
  return {
    jobs: [
      {
        id: id(720),
        subject_id: lotOf[partId],
        stage: 'research',
        state: 'ready',
        ...extra,
        proposals: [
          proposal(
            730,
            catalogue.supplier
              ? unfilled(lotOf[partId], summary, { ...none, ...catalogue })
              : researched(partId, summary, catalogue),
          ),
        ],
        questions: [],
      },
    ],
  } as unknown as ProcessingSnapshotDto
}

const withGct = {
  ...capture,
  observations: [
    ...capture.observations,
    observation(920, 'company', '31', 'Global Connector Technology', {
      kind: 'company',
      manufacturer: true,
      supplier: false,
    }),
  ],
} as unknown as CaptureSnapshotDto

test('a proposed new manufacturer is a decision, with a likely existing match by initials', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: withGct,
    processing: catalogueJob(partB, {
      manufacturer: {
        company: proposedNew('GCT', 'The reel label reads GCT'),
        mpn: 'R-10',
        ...sourced,
      },
    }),
    lotGroups: null,
  })
  validate('BatchRecords', result)
  const gct = of(result.records, 'company').find((record) => record.proposed?.name === 'GCT')
  assert.strictEqual(gct?.key, `company:proposed:manufacturer:${partB}`)
  assert.strictEqual(gct?.state, 'choose')
  assert.strictEqual(gct?.decision?.code, 'company_proposed_new')
  assert.deepEqual(gct?.part_ids, [partB])
  assert.deepEqual(gct?.proposed, {
    role: 'manufacturer',
    name: 'GCT',
    reason: 'The reel label reads GCT',
    number: 'R-10',
    likely: {
      reference: {
        observation_id: id(920),
        target_context_id: context,
        model: 'company',
        pk: '31',
      },
      label: 'Global Connector Technology',
      why: 'Its initials are GCT',
    },
  })
  assert.strictEqual(result.counts.find((count) => count.type === 'company')?.decide, 1)
})

test('a proposed new company has no likely match without a rule that finds one', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: withGct,
    processing: catalogueJob(partB, {
      manufacturer: {
        company: proposedNew('Acme Reels', 'Printed on the box'),
        mpn: 'A-1',
        ...sourced,
      },
    }),
    lotGroups: null,
  })
  assert.strictEqual(
    of(result.records, 'company').find((record) => record.proposed?.name === 'Acme Reels')?.proposed
      ?.likely,
    null,
  )
})

test('a role the Part already has is not asked about again', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: withGct,
    processing: catalogueJob(partA, {
      manufacturer: {
        company: proposedNew('GCT', 'The reel label reads GCT'),
        mpn: 'R-10',
        ...sourced,
      },
    }),
    lotGroups: null,
  })
  assert.strictEqual(
    of(result.records, 'company').some((record) => record.proposed?.name === 'GCT'),
    false,
  )
})

test('values the executor cannot create are listed on the Part as not supported yet, with the reason', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: catalogueJob(partB, {
      category: proposedNew('Thin-film resistors', 'The packet says thin film'),
      parameters: [
        { name: 'Tolerance', value: '1%', template: null, category_mapping: null, ...sourced },
        {
          name: 'Resistance',
          value: '10 kΩ',
          template: ref(903, 'parameter_template'),
          category_mapping: null,
          ...sourced,
        },
      ],
      supplier: {
        company: { choice: 'existing', reference: ref(909, 'company'), ...sourced },
        sku: 'S-10',
        price: { amount: '0.1', currency: 'USD' },
        ...sourced,
      },
    }),
    lotGroups: null,
  })
  validate('BatchRecords', result)
  const part = of(result.records, 'part').find((record) => record.key === `part:${partB}`)
  assert.deepEqual(part?.unsupported, [
    {
      field: 'category',
      value: 'Thin-film resistors',
      why: 'This deployment can’t create categories: it isn’t set up to add catalogue records to InvenTree.',
      reason: 'The packet says thin film',
      nearest: 'Choose one of the existing categories.',
    },
    {
      field: 'parameter',
      value: 'Tolerance: 1%',
      why: 'This deployment can’t create parameter templates: it isn’t set up to add catalogue records to InvenTree.',
      reason: null,
      nearest: 'Use an existing parameter template, or leave the value out.',
    },
    {
      field: 'parameter',
      value: 'Resistance: 10 kΩ',
      why: 'This deployment can’t link a template to a category: it isn’t set up to add catalogue records to InvenTree.',
      reason: null,
      nearest: 'Map the template to the category in InvenTree, then read it again.',
    },
    {
      field: 'supplier',
      value: '0.1 USD',
      why: 'Supplier prices are not supported yet.',
      reason: null,
      nearest: 'Record the price in InvenTree after approval.',
    },
  ])
  assert.strictEqual(
    of(result.records, 'part').find((record) => record.key === `part:${partA}`)?.unsupported,
    undefined,
  )
})

test('every value the shared assessment cannot apply is listed, never dropped', () => {
  const long = 'x'.repeat(251)
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: withGct,
    processing: catalogueJob(partD, {
      category: proposedNew('Thin-film resistors', 'The packet says thin film'),
      parameters: [
        {
          name: 'Resistance',
          value: '10 kΩ',
          template: ref(903, 'parameter_template'),
          category_mapping: ref(905, 'category_parameter'),
          ...sourced,
        },
      ],
      manufacturer: {
        company: proposedNew('GCT', 'The reel label reads GCT'),
        mpn: 'R-10',
        ...sourced,
      },
      supplier: {
        company: { choice: 'existing', reference: ref(909, 'company'), ...sourced },
        sku: null,
        price: null,
        ...sourced,
      },
      description: { text: long, ...sourced },
    }),
    lotGroups: null,
  })
  validate('BatchRecords', result)
  // Part D is matched in InvenTree, so the new manufacturer is listed rather than decided.
  assert.strictEqual(
    of(result.records, 'company').some((record) => record.proposed?.name === 'GCT'),
    false,
  )
  const part = of(result.records, 'part').find((record) => record.key === `part:${partD}`)
  assert.deepEqual(
    part?.unsupported?.map((item) => [item.field, item.value, item.why, item.reason]),
    [
      [
        'category',
        'Thin-film resistors',
        'This deployment can’t create categories: it isn’t set up to add catalogue records to InvenTree.',
        'The packet says thin film',
      ],
      ['parameter', 'Resistance: 10 kΩ', 'This parameter waits for an existing category.', null],
      [
        'manufacturer',
        'GCT · R-10',
        'This deployment can’t create manufacturers: it isn’t set up to add catalogue records to InvenTree.',
        'The reel label reads GCT',
      ],
      ['supplier', 'Yageo', 'A supplier part needs a SKU.', null],
      ['description', long, 'A description must be one line of at most 250 characters.', null],
    ],
  )
})

const twoParts = (first: Catalogue, second: Catalogue) =>
  ({
    jobs: [
      ...catalogueJob(partB, first).jobs,
      { ...catalogueJob(partC, second).jobs[0], id: id(721) },
    ],
  }) as unknown as ProcessingSnapshotDto

test('each Part proposing the same new company gets its own decision with its own number', () => {
  const withC = {
    ...withGct,
    parts: withGct.parts.map((item) =>
      item.id === partC ? { ...item, choice: { mode: 'create', spec: specB } } : item,
    ),
  } as unknown as CaptureSnapshotDto
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: withC,
    processing: twoParts(
      { manufacturer: { company: proposedNew('GCT', 'Label'), mpn: 'USB4105', ...sourced } },
      { manufacturer: { company: proposedNew('GCT', 'Label'), mpn: 'USB4085', ...sourced } },
    ),
    lotGroups: null,
  })
  const gct = of(result.records, 'company').filter((record) => record.proposed?.name === 'GCT')
  assert.deepEqual(
    gct.map((record) => [record.label, record.part_ids, record.proposed?.number]),
    [
      ['GCT for Metal film resistor', [partB], 'USB4105'],
      ['GCT for Metal film resistor', [partC], 'USB4085'],
    ],
  )
})

test('a Part already matched in InvenTree, or still unset, gets no company decision', () => {
  for (const subject of [partD, partC]) {
    const result = projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      capture: withGct,
      processing: catalogueJob(subject, {
        manufacturer: { company: proposedNew('GCT', 'Label'), mpn: 'R-1', ...sourced },
      }),
      lotGroups: null,
    })
    assert.strictEqual(
      of(result.records, 'company').some((record) => record.proposed?.name === 'GCT'),
      false,
    )
  }
})

test('names keep their identity in any script, and an empty match is no match', () => {
  const capture = {
    ...withGct,
    observations: [
      ...withGct.observations,
      observation(921, 'company', '41', '村田製作所', {
        kind: 'company',
        manufacturer: true,
        supplier: false,
      }),
      observation(922, 'company', '42', 'Radiall', {
        kind: 'company',
        manufacturer: true,
        supplier: false,
      }),
      observation(923, 'company', '43', 'Murata Manufacturing', {
        kind: 'company',
        manufacturer: true,
        supplier: false,
      }),
    ],
  } as unknown as CaptureSnapshotDto
  const likely = (name: string) =>
    of(
      projectRecords({
        settings: DEFAULT_DECISION_SETTINGS,
        capture,
        processing: catalogueJob(partB, {
          manufacturer: { company: proposedNew(name, 'Label'), mpn: 'R-1', ...sourced },
        }),
        lotGroups: null,
      }).records,
      'company',
    ).find((record) => record.proposed)?.proposed?.likely?.label ?? null
  assert.strictEqual(likely('村田製作所'), '村田製作所')
  assert.strictEqual(likely('東芝'), null)
  assert.strictEqual(likely('ADI'), null)
  assert.strictEqual(likely('Murata'), 'Murata Manufacturing')
})

test('no likely match is offered when several companies fit the same rule', () => {
  const company = (n: number, pk: string, label: string, manufacturer = true) =>
    observation(n, 'company', pk, label, { kind: 'company', manufacturer, supplier: !manufacturer })
  const likely = (...observations: ReturnType<typeof observation>[]) =>
    of(
      projectRecords({
        settings: DEFAULT_DECISION_SETTINGS,
        capture: { ...withGct, observations } as unknown as CaptureSnapshotDto,
        processing: catalogueJob(partB, {
          manufacturer: { company: proposedNew('Yageo', 'Label'), mpn: 'R-1', ...sourced },
        }),
        lotGroups: null,
      }).records,
      'company',
    ).find((record) => record.proposed)?.proposed?.likely?.reference ?? null

  assert.isNull(likely(company(921, '41', 'Yageo'), company(922, '42', 'YAGEO')))
  assert.isNull(likely(company(921, '41', 'Yageo Europe'), company(922, '42', 'Yageo Taiwan')))
  // A closer fit is still offered over a looser one.
  const closest = likely(company(921, '41', 'Yageo Europe'), company(922, '42', 'Yageo'))
  assert.strictEqual(closest?.pk, '42')
  // One company read twice is one company, as it was read last.
  const again = likely(company(921, '41', 'Yageo'), company(922, '41', 'Yageo'))
  assert.strictEqual(again?.observation_id, id(922))
  // A company renamed since it was first read still fits by its earlier name, but isn't offered by it.
  const renamed = [company(921, '41', 'Yageo'), company(923, '41', 'Resistor Works')]
  assert.isNull(likely(...renamed, company(922, '42', 'YAGEO')))
  assert.isNull(likely(...renamed))
  // Nor does its earlier name leave a looser fit looking like the only one.
  assert.isNull(likely(...renamed, company(922, '42', 'Yageo Taiwan')))
  // One that is no longer a manufacturer isn't offered as it was.
  assert.isNull(likely(company(921, '41', 'Yageo'), company(923, '41', 'Yageo', false)))
})

test('a current proposal wins over a superseded one', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: withGct,
    processing: {
      jobs: [
        ...catalogueJob(
          partB,
          {
            manufacturer: {
              company: proposedNew('Old Co', 'Earlier guess'),
              mpn: 'R-1',
              ...sourced,
            },
          },
          { state: 'superseded' },
        ).jobs,
        {
          ...catalogueJob(partB, {
            manufacturer: { company: proposedNew('GCT', 'Label'), mpn: 'R-2', ...sourced },
          }).jobs[0],
          id: id(722),
        },
      ],
    } as unknown as ProcessingSnapshotDto,
    lotGroups: null,
  })
  assert.deepEqual(
    of(result.records, 'company')
      .filter((record) => record.proposed)
      .map((record) => record.proposed?.name),
    ['GCT'],
  )
})

test('a superseded catalogue no longer counts once a current job has proposed', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: withGct,
    processing: {
      jobs: [
        ...catalogueJob(
          partB,
          {
            manufacturer: {
              company: proposedNew('Old Co', 'Earlier guess'),
              mpn: 'R-1',
              ...sourced,
            },
          },
          { state: 'superseded' },
        ).jobs,
        {
          ...catalogueJob(partB, {}).jobs[0],
          id: id(723),
          proposals: [
            {
              id: id(740),
              message_id: id(741),
              value: researched(partB, 'Identity only.', {}),
            },
          ],
        },
      ],
    } as unknown as ProcessingSnapshotDto,
    lotGroups: null,
  })
  assert.strictEqual(
    of(result.records, 'company').some((record) => record.proposed),
    false,
  )
})

test('a stale catalogue gives way to the current one from the same job', () => {
  const stale = catalogueJob(partB, {
    manufacturer: {
      company: proposedNew('GCT', 'The reel label reads GCT'),
      mpn: 'R-10',
      ...sourced,
    },
  })
  const job = stale.jobs[0]
  const [first] = job.proposals
  const revised = {
    ...first,
    id: id(731),
    message_id: id(732),
    value: researched(partB, 'Thin-film resistor.', {}),
    currentness: { state: 'current' },
  }
  const processing = {
    jobs: [
      {
        ...job,
        proposals: [
          { ...first, currentness: { state: 'stale', reason: 'operator_correction' } },
          revised,
        ],
      },
    ],
  } as unknown as ProcessingSnapshotDto
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: withGct,
    processing,
    lotGroups: null,
  })
  assert.strictEqual(
    of(result.records, 'company').some((record) => record.proposed?.name === 'GCT'),
    false,
  )
})

test('a field credited to a proposal carries its level, its medium and its sources summary', () => {
  const catalogue = structuredClone(partACatalogue)
  Object.assign(catalogue.category as object, {
    source_kind: 'label',
    confidence: 'high',
    sources: [noteSource],
  })
  Object.assign(catalogue.manufacturer as object, {
    source_kind: 'distributor_page',
    confidence: 'low',
    sources: [noteSource],
  })
  Object.assign((catalogue.manufacturer as Catalogue).company as object, { confidence: 'medium' })
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: partAUnfilled(catalogue, ['SMD']),
    lotGroups: null,
  })
  validate('BatchRecords', result)
  const part = of(result.records, 'part')[0]
  const oneNote = {
    count: 1,
    kinds: [{ kind: 'note', count: 1 }],
    entries: [{ kind: 'note', note_id: id(800) }],
    conflict: false,
    conflicting: 0,
    others: [],
  } satisfies RecordSourcesDto
  assert.deepEqual(part.fields.find((field) => field.name === 'category')?.origin, {
    kind: 'step',
    step: 'research',
    proposal_id: id(710),
    source_kind: 'label',
    confidence: 'high',
    sources: oneNote,
  })
  // Tags were not given a kind, so their origin names the step alone.
  assert.deepEqual(part.fields.find((field) => field.name === 'tags')?.origin, {
    kind: 'step',
    step: 'research',
    proposal_id: id(710),
  })
  const manufacturer = of(result.records, 'manufacturer_part')[0]
  assert.deepEqual(
    manufacturer.fields.map((field) => field.origin),
    [
      // The company choice has its own level; its medium is the value's.
      {
        kind: 'step',
        step: 'research',
        proposal_id: id(710),
        source_kind: 'distributor_page',
        confidence: 'medium',
        sources: oneNote,
      },
      {
        kind: 'step',
        step: 'research',
        proposal_id: id(710),
        source_kind: 'distributor_page',
        confidence: 'low',
        sources: oneNote,
      },
    ],
  )
})

test('a record that already exists in the target names the record it maps to', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: undefined,
    lotGroups: null,
  })
  validate('BatchRecords', result)
  const mapped = (key: string) => result.records.find((record) => record.key === key)?.mapped
  assert.deepEqual(mapped('category:' + ref(901, 'category').pk), {
    model: 'category',
    pk: ref(901, 'category').pk,
  })
  assert.deepEqual(mapped(`part:${partD}`), { model: 'part', pk: ref(912, 'part').pk })
  assert.deepEqual(mapped('location:' + ref(913, 'location').pk), {
    model: 'location',
    pk: ref(913, 'location').pk,
  })
  // A Part the batch creates is not in the target yet.
  assert.strictEqual(mapped(`part:${partA}`), undefined)
})

test('existing values come back per mapped record, or say why they could not be read', () => {
  validate('RecordExistingValues', {
    target_context_id: context,
    records: [
      {
        key: `part:${partD}`,
        status: 'found',
        fields: [
          { name: 'name', value: 'RES 1k 0603' },
          { name: 'description', value: null },
        ],
      },
      { key: 'company:manufacturer:909', status: 'not_found' },
      { key: 'category:901', status: 'unavailable' },
    ],
    truncated: false,
  })
  assert.throws(() =>
    validate('RecordExistingValues', {
      target_context_id: context,
      records: [{ key: 'x', status: 'found' }],
      truncated: false,
    }),
  )
})

test('a parameter keeps the values it was not given and why, and a Part names the templates its category still needs', () => {
  const extra = [
    observation(906, 'parameter_template', '202', 'Power', {
      kind: 'parameter_template',
      model_type: 'part.part',
      enabled: true,
    }),
    observation(907, 'category_parameter', '302', 'Resistors · Power', {
      kind: 'category_parameter',
      category_id: '81',
      template_id: '202',
    }),
  ]
  const withPower = {
    ...capture,
    observations: [...capture.observations, ...extra],
  } as unknown as CaptureSnapshotDto
  const catalogue = structuredClone(partACatalogue)
  catalogue.parameters = [
    {
      name: 'Resistance',
      value: '4.7 kΩ',
      template: ref(903, 'parameter_template'),
      category_mapping: ref(905, 'category_parameter'),
      ...sourced,
      source_kind: 'label',
      confidence: 'high',
      alternatives: [
        {
          value: '4.75 kΩ',
          sources: [noteSource],
          source_kind: 'distributor_page',
          confidence: 'medium',
        },
      ],
      chosen_because: 'Using the label.',
    },
  ]
  const power = {
    observation_id: id(906),
    target_context_id: context,
    model: 'parameter_template',
    pk: '202',
  }
  catalogue.required_missing = [
    {
      name: 'Power',
      template: power,
      category_mapping: {
        ...power,
        observation_id: id(907),
        model: 'category_parameter',
        pk: '302',
      },
      reason: 'Not in the datasheet pages read.',
    },
    // A template the Part already has a value for is not missing.
    {
      name: 'Resistance',
      template: ref(903, 'parameter_template'),
      category_mapping: ref(905, 'category_parameter'),
      reason: 'Not read.',
    },
  ]
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: withPower,
    processing: partAUnfilled(catalogue),
    lotGroups: null,
  })
  validate('BatchRecords', result)
  const value = result.records.find((record) => record.key === `parameter:${partA}:201`)
  assert.deepEqual(value?.fields[0].origin, {
    kind: 'step',
    step: 'research',
    proposal_id: id(710),
    source_kind: 'label',
    confidence: 'high',
    // Sure of a value whose sources conflict: the level stays High, the conflict is worked out.
    sources: {
      count: 1,
      kinds: [{ kind: 'note', count: 1 }],
      entries: [{ kind: 'note', note_id: id(800) }],
      conflict: true,
      conflicting: 2,
      others: [
        {
          value: '4.75 kΩ',
          from: [
            {
              step: 'research',
              proposal_id: id(710),
              alternative: true,
              confidence: 'medium',
              sources: [{ kind: 'note', note_id: id(800) }],
            },
          ],
        },
      ],
    },
    alternatives: [{ value: '4.75 kΩ', confidence: 'medium', source_kind: 'distributor_page' }],
    chosen_because: 'Using the label.',
  })
  const part = result.records.find((record) => record.key === `part:${partA}`)
  assert.deepEqual(part?.required_missing, [
    { template_pk: '202', name: 'Power', reason: 'Not in the datasheet pages read.' },
  ])
  // A Part whose proposal names no missing template carries none.
  assert.strictEqual(
    result.records.find((record) => record.key === `part:${partB}`)?.required_missing,
    undefined,
  )
})

test('a Part names at most 32 missing templates, however many its proposals list', () => {
  // One proposal lists at most 32, so it takes two to pass the limit.
  const listing = (first: number) => ({
    ...partACatalogue,
    required_missing: Array.from({ length: 20 }, (_, index) => ({
      name: `Template ${first + index}`,
      template: { ...ref(903, 'parameter_template'), pk: String(1000 + first + index) },
      category_mapping: { ...ref(905, 'category_parameter'), pk: String(2000 + first + index) },
      reason: 'Not read.',
    })),
  })
  const [job] = partAUnfilled(listing(0)).jobs
  const proposals = [...job.proposals, proposal(720, unfilled(lotOf[partA], summaryA, listing(20)))]
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: { jobs: [{ ...job, proposals }] } as unknown as ProcessingSnapshotDto,
    lotGroups: null,
  })
  validate('BatchRecords', result)
  const part = result.records.find((record) => record.key === `part:${partA}`)
  assert.strictEqual(part?.required_missing?.length, 32)
})

test("a proposal may keep a value's alternatives and the templates its category still needs", () => {
  const parameter = {
    name: 'Voltage',
    value: '25 V',
    template: null,
    category_mapping: null,
    sources: [{ kind: 'note', note_id: id(800), text_sha256: 'a'.repeat(64) }],
    confidence: 'high',
  }
  const base = {
    category: null,
    parameters: [parameter],
    manufacturer: null,
    supplier: null,
    description: null,
  }
  validate('CatalogueProposal', base)
  validate('CatalogueProposal', {
    ...base,
    parameters: [
      {
        ...parameter,
        alternatives: [
          {
            value: '35 V',
            sources: parameter.sources,
            source_kind: 'distributor_page',
            confidence: 'low',
          },
        ],
        chosen_because: 'Using the label.',
      },
    ],
    required_missing: [
      {
        name: 'Voltage rating',
        template: ref(903, 'parameter_template'),
        category_mapping: ref(905, 'category_parameter'),
        reason: 'Not in the datasheet pages read.',
      },
    ],
  })
  assert.throws(() =>
    validate('CatalogueProposal', {
      ...base,
      parameters: [{ ...parameter, alternatives: [] }],
    }),
  )
  // Every value and alternative carries a level.
  const { confidence: _level, ...unlevelled } = parameter
  assert.throws(() => validate('CatalogueProposal', { ...base, parameters: [unlevelled] }))
})

test('a new Part says which existing Part it did not reuse and why its category was chosen', () => {
  const catalogue = structuredClone(partACatalogue)
  catalogue.category = {
    choice: 'existing',
    reference: ref(901, 'category'),
    ...sourced,
    reason: '14 existing 0603 resistors live here and share its templates.',
    alternative: { name: 'Thick film', reason: 'A new sub-category for this composition.' },
  }
  catalogue.not_reused = {
    part: ref(912, 'part'),
    label: 'RES 10k 5% 0603',
    reason: 'Different tolerance.',
  }
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: partAUnfilled(catalogue),
    lotGroups: null,
  })
  validate('BatchRecords', result)
  const part = result.records.find((record) => record.key === `part:${partA}`)
  assert.deepEqual(part?.reuse, {
    reference: ref(912, 'part'),
    label: 'RES 10k 5% 0603',
    reason: 'Different tolerance.',
  })
  assert.deepEqual(part?.category_reason, {
    reason: '14 existing 0603 resistors live here and share its templates.',
    alternative: { name: 'Thick film', reason: 'A new sub-category for this composition.' },
  })
  // Without either, the Part carries neither.
  const plain = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing,
    lotGroups: null,
  })
  const bare = plain.records.find((record) => record.key === `part:${partA}`)
  assert.strictEqual(bare?.reuse, undefined)
  assert.strictEqual(bare?.category_reason, undefined)
})

test('a category the Part has moved away from gives no reasoning for the one it has now', () => {
  const catalogue = structuredClone(partACatalogue)
  catalogue.category = {
    choice: 'existing',
    reference: { ...ref(901, 'category'), pk: '99' },
    ...sourced,
    reason: 'For another category.',
  }
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: partAProcessing(catalogue),
    lotGroups: null,
  })
  assert.strictEqual(
    result.records.find((record) => record.key === `part:${partA}`)?.category_reason,
    undefined,
  )
})

const tolerance = {
  name: 'Tolerance',
  value: '1%',
  template: null,
  category_mapping: null,
  ...sourced,
}
const unlinked = {
  name: 'Resistance',
  value: '10 kΩ',
  template: ref(903, 'parameter_template'),
  category_mapping: null,
  ...sourced,
}

test('with catalogue creation, a Part being created offers new records as drafts instead', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: catalogueJob(partB, {
      category: proposedNew('Thin-film resistors', 'The packet says thin film'),
      parameters: [tolerance, unlinked],
      manufacturer: {
        company: proposedNew('GCT', 'The reel label reads GCT'),
        mpn: 'R-10',
        ...sourced,
      },
    }),
    lotGroups: null,
    catalogueCreation: true,
  })
  validate('BatchRecords', result)
  const part = of(result.records, 'part').find((record) => record.key === `part:${partB}`)
  assert.deepEqual(part?.draft_offers, [
    { field: 'category', name: 'Thin-film resistors', reason: 'The packet says thin film' },
    { field: 'parameter', name: 'Tolerance', reason: null, value: '1%' },
    {
      field: 'parameter',
      name: 'Resistance',
      reason: null,
      value: '10 kΩ',
      template: ref(903, 'parameter_template'),
    },
  ])
  assert.strictEqual(part?.unsupported, undefined)
  const gct = of(result.records, 'company').find((record) => record.proposed?.name === 'GCT')
  assert.strictEqual(gct?.proposed?.can_create, true)
  assert.strictEqual(
    gct?.decision?.detail,
    'Use an existing company, pick another, or create GCT as a new manufacturer.',
  )
})

test('without catalogue creation, a new manufacturer decision says this deployment can’t create it', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: catalogueJob(partB, {
      manufacturer: {
        company: proposedNew('GCT', 'The reel label reads GCT'),
        mpn: 'R-10',
        ...sourced,
      },
    }),
    lotGroups: null,
  })
  const gct = of(result.records, 'company').find((record) => record.proposed?.name === 'GCT')
  assert.strictEqual(gct?.proposed?.can_create, undefined)
  assert.strictEqual(
    gct?.decision?.detail,
    'This deployment can’t create manufacturers: it isn’t set up to add catalogue records to InvenTree. Use an existing company or pick another.',
  )
})

const draft = (n: number, kind: string, value: object) => ({
  draft_id: id(n),
  kind,
  value,
  version: '6',
  actor_id: id(2),
  created_at: '2026-12-11T00:00:00.000Z',
})
const drafted = {
  ...capture,
  catalogue_drafts: [
    draft(950, 'category', { name: 'Thin film', parent: ref(901, 'category') }),
    draft(951, 'parameter_template', {
      name: 'Tolerance',
      units: '%',
      choices: [],
      checkbox: false,
    }),
    draft(952, 'category_parameter', {
      category: { draft_id: id(950), kind: 'category' },
      template: { draft_id: id(951), kind: 'parameter_template' },
    }),
    draft(953, 'manufacturer', { name: 'GCT' }),
    draft(954, 'manufacturer', { name: 'Unused Co' }),
  ],
  parts: capture.parts.map((part) =>
    part.id === partB
      ? {
          ...part,
          choice: {
            mode: 'create',
            spec: {
              ...specB,
              category: { draft_id: id(950), kind: 'category' },
              parameters: [
                {
                  template: { draft_id: id(951), kind: 'parameter_template' },
                  category_mapping: { draft_id: id(952), kind: 'category_parameter' },
                  value: '1%',
                },
              ],
              manufacturer: { company: { draft_id: id(953), kind: 'manufacturer' }, mpn: 'R-10' },
            },
          },
        }
      : part,
  ),
} as unknown as CaptureSnapshotDto

test('every draft is a new record, named as new, and says this deployment doesn’t create it yet', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: drafted,
    processing: catalogueJob(partB, {
      category: proposedNew('Thin film', 'The packet says thin film'),
      parameters: [tolerance],
    }),
    lotGroups: null,
  })
  validate('BatchRecords', result)
  const byKey = new Map(result.records.map((record) => [record.key, record]))
  assert.deepEqual(
    [...byKey.values()]
      .filter((record) => record.catalogue_draft)
      .map((record) => [record.key, record.type, record.label, record.state, record.part_ids])
      .sort(([left], [right]) => (String(left) < String(right) ? -1 : 1)),
    [
      [`category:draft:${id(950)}`, 'category', 'Thin film (new)', 'new', [partB]],
      [
        `category_parameter:draft:${id(952)}`,
        'parameter_template',
        'Tolerance in Thin film (new link)',
        'new',
        [partB],
      ],
      [`company:manufacturer:draft:${id(953)}`, 'company', 'GCT (new)', 'new', [partB]],
      [`company:manufacturer:draft:${id(954)}`, 'company', 'Unused Co (new)', 'new', []],
      [
        `parameter_template:draft:${id(951)}`,
        'parameter_template',
        'Tolerance (new)',
        'new',
        [partB],
      ],
    ],
  )
  assert.strictEqual(byKey.get(`category:draft:${id(950)}`)?.catalogue_unapplied, true)
  const part = byKey.get(`part:${partB}`)!
  assert.strictEqual(
    part.fields?.find((field) => field.name === 'category')?.value,
    'Thin film (new)',
  )
  // Without catalogue creation the proposal's new category stays listed as unsupported.
  assert.strictEqual(
    part.unsupported?.some((item) => item.field === 'category'),
    true,
  )
  const parameter = byKey.get(`parameter:${partB}:draft:${id(951)}`)
  assert.deepEqual(parameter?.target, {
    kind: 'parameter',
    part_subject_id: partB,
    template_draft_id: id(951),
  })
  assert.strictEqual(parameter?.label, 'Tolerance (new): 1%')
})

test('a new supplier is one record, with every Part that names it, and exists once a round made it', () => {
  const [chosen, named] = [960, 961]
  const settings = { ...draftSettings(id(1)), default_location_draft: null }
  const supplier = (n: number, name: string) =>
    draft(n, 'company', { name, description: '', also_manufacturer: false, logo: null })
  const input = {
    settings: DEFAULT_DECISION_SETTINGS,
    capture: {
      ...capture,
      settings_intent: {
        ...settings,
        value: {
          ...settings.value,
          supplier: { absent: false, selection: { mode: 'draft', draft_id: id(chosen) } },
        },
      },
      reference_drafts: [
        supplier(chosen, 'Rockby'),
        supplier(named, 'Mouser'),
        supplier(962, 'Old'),
      ],
      parts: capture.parts.map((part) =>
        part.id === partB
          ? {
              ...part,
              choice: {
                mode: 'create',
                spec: {
                  ...specB,
                  supplier: { company: { draft_id: id(named), kind: 'company' }, sku: 'M-1' },
                },
              },
            }
          : part,
      ),
    } as unknown as CaptureSnapshotDto,
    processing: undefined,
    lotGroups: null,
  }
  const result = projectRecords(input)
  validate('BatchRecords', result)
  const suppliers = (records: typeof result.records) =>
    records
      .filter((record) => record.supplier_draft)
      .map((record) => [record.key, record.label, record.state, record.part_ids])
  assert.deepEqual(suppliers(result.records), [
    [`company:supplier:draft:${id(chosen)}`, 'Rockby (new)', 'new', []],
    [`company:supplier:draft:${id(named)}`, 'Mouser (new)', 'new', [partB]],
  ])
  const field = (records: typeof result.records) =>
    records
      .find((record) => record.key === `supplier_part:${partB}`)
      ?.fields?.find(({ name }) => name === 'company')?.value
  assert.strictEqual(field(result.records), 'Mouser (new)')
  // It needs no catalogue creation, so nothing says it can't be made.
  assert.isFalse(
    result.records.some((record) => record.supplier_draft && record.catalogue_unapplied),
  )

  // One chosen for an existing Part is in use too, though no Part's own spec names it.
  const { capture: held } = input
  const existing = projectRecords({
    ...input,
    capture: { ...held, settings_intent: null, parts: capture.parts },
    companyParts: [
      {
        lot_id: held.lots[0]!.id,
        part_pk: '144',
        role: 'supplier',
        choice: { company: { draft_id: id(named), kind: 'company' }, number: 'M-1' },
      },
    ],
  })
  assert.deepEqual(suppliers(existing.records), [
    [`company:supplier:draft:${id(named)}`, 'Mouser (new)', 'new', []],
  ])

  const made = projectRecords({
    ...input,
    madeRecords: [
      {
        kind: 'draft',
        subject_id: id(named),
        round: { round_number: '1', run_id: id(980), outcome: 'made', pk: '64' },
      },
    ],
  })
  assert.deepEqual(suppliers(made.records)[1]!.slice(1, 3), ['Mouser', 'exists'])
  assert.strictEqual(field(made.records), 'Mouser')
})

test('with catalogue creation, a value the Part already takes from a draft is not offered again', () => {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: drafted,
    processing: catalogueJob(partB, {
      category: proposedNew('Thin film', 'The packet says thin film'),
      parameters: [tolerance],
    }),
    lotGroups: null,
    catalogueCreation: true,
  })
  const part = of(result.records, 'part').find((record) => record.key === `part:${partB}`)
  assert.strictEqual(part?.draft_offers, undefined)
  assert.strictEqual(part?.unsupported, undefined)
  assert.strictEqual(
    result.records.find((record) => record.key === `category:draft:${id(950)}`)
      ?.catalogue_unapplied,
    undefined,
  )
})

test('what a round made exists, without “(new)”, and what it didn’t make is still new', () => {
  const round = (outcome: 'made' | 'gone', pk: string) => ({
    round_number: '1',
    run_id: id(980),
    outcome,
    pk,
  })
  const draftMade = (n: number, pk: string) => ({
    kind: 'draft' as const,
    subject_id: id(n),
    round: round('made', pk),
  })
  const lot = drafted.lots.find((item) => item.part_subject_id === partB)!
  const input = {
    settings: DEFAULT_DECISION_SETTINGS,
    capture: drafted,
    processing: undefined,
    lotGroups: null,
    catalogueCreation: true,
  }
  const result = projectRecords({
    ...input,
    madeRecords: [
      draftMade(950, '61'),
      draftMade(951, '62'),
      draftMade(952, '63'),
      { ...draftMade(953, '64'), round: round('gone', '64') },
      { kind: 'part', subject_id: partB, round: round('made', '65') },
      { kind: 'parameter', subject_id: partB, template: id(951), round: round('made', '66') },
    ],
    lotRounds: [
      {
        lot_id: lot.id,
        approved: true,
        claimed_by: { round_number: '1', run_id: id(980), outcome: 'made', live: true },
        steps: [],
      },
    ],
  })
  validate('BatchRecords', result)
  const read = (records: typeof result.records, key: string) => {
    const found = records.find((record) => record.key === key)!
    return [found.label, found.state, found.made_by?.pk]
  }
  const expected: [string, unknown[]][] = [
    [`category:draft:${id(950)}`, ['Thin film', 'exists', '61']],
    [`parameter_template:draft:${id(951)}`, ['Tolerance', 'exists', '62']],
    [`category_parameter:draft:${id(952)}`, ['Tolerance in Thin film', 'exists', '63']],
    [`company:manufacturer:draft:${id(953)}`, ['GCT (new)', 'new', '64']],
    [`company:manufacturer:draft:${id(954)}`, ['Unused Co (new)', 'new', undefined]],
    [`parameter:${partB}:draft:${id(951)}`, ['Tolerance: 1%', 'exists', '66']],
  ]
  for (const [key, record] of expected) {
    assert.deepEqual(read(result.records, key), record, key)
  }
  const part = result.records.find((record) => record.key === `part:${partB}`)!
  assert.deepEqual([part.state, part.made_by?.pk], ['exists', '65'])
  // The Part was made, but not its manufacturer part.
  assert.strictEqual(
    result.records.find((record) => record.key === `manufacturer_part:${partB}`)?.state,
    'new',
  )
  const newParts = (records: typeof result) =>
    records.counts.find((count) => count.type === 'part')!.new
  assert.strictEqual(newParts(projectRecords(input)) - newParts(result), 1)

  const stock = (records: typeof result.records) =>
    records.find((record) => record.key === `stock_item:${lot.id}`)?.state
  assert.deepEqual([stock(projectRecords(input).records), stock(result.records)], ['new', 'exists'])
})

test('without Processing, any edit of a made Part says it no longer matches', () => {
  const made = specB as unknown as CapturePartSpecDto
  const changedBy = (description: string | undefined, withoutAgents: boolean) => {
    const edited = {
      ...capture,
      parts: capture.parts.map((part) =>
        part.id === partB
          ? { ...part, choice: { mode: 'create', spec: { ...made, description } } }
          : part,
      ),
    } as unknown as CaptureSnapshotDto
    const { records } = projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      capture: edited,
      processing: undefined,
      withoutAgents,
      lotGroups: null,
      madeRecords: [
        {
          kind: 'part',
          subject_id: partB,
          approved: made,
          round: { round_number: '1', run_id: id(980), outcome: 'made', pk: '65' },
        },
      ],
    })
    return records.find((record) => record.key === `part:${partB}`)?.made_by?.changed_since
  }
  assert.isTrue(changedBy('Counted again', true))
  assert.isUndefined(changedBy(made.description, true))
  // Processing that couldn't be read may hold the description a plan would use.
  assert.isUndefined(changedBy('Counted again', false))
})
