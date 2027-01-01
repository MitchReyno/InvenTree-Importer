import { EMPTY_CAPTURE, examineIdentity, processingJob } from './testing/index.ts'
import { DEFAULT_DECISION_SETTINGS } from './agents.ts'
import { assert, describe, test } from 'vitest'
import {
  applyRecordChange,
  projectRecords,
  validate,
  type BatchMatchDto,
  type BatchRecordDto,
  type BatchRecordsDto,
  type CaptureSnapshotDto,
  type InventoryPartSpecDto,
  type ProcessingSnapshotDto,
  type RecordsInput,
} from './index.ts'

const context = '1c6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03'
const id = (n: number) => `1c6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

type Model =
  'category' | 'parameter_template' | 'category_parameter' | 'company' | 'part' | 'location'
const observation = (n: number, model: Model, pk: string, label: string, mapping?: object) => ({
  id: id(n),
  model,
  pk,
  ...(mapping ? { mapping } : {}),
  target_context_id: context,
  label,
  observed_at: '2026-11-30T00:00:00.000Z',
})
const observations = [
  observation(901, 'category', '81', 'Crystals', { kind: 'category' }),
  observation(902, 'category', '82', 'Oscillators', { kind: 'category' }),
  observation(903, 'parameter_template', '201', 'Frequency', {
    kind: 'parameter_template',
    model_type: 'part.part',
    enabled: true,
  }),
  observation(905, 'category_parameter', '301', 'Crystals · Frequency', {
    kind: 'category_parameter',
    category_id: '81',
    template_id: '201',
  }),
  observation(909, 'company', '12', 'Diodes Incorporated', {
    kind: 'company',
    manufacturer: true,
    supplier: false,
  }),
  observation(912, 'part', '144', 'RES-0144'),
  observation(914, 'part', '12', 'MCU-0012'),
  observation(913, 'location', '43', 'Bin 43'),
]
const ref = <M extends Model>(n: number, model: M) => {
  const found = observations.find((item) => item.id === id(n))!
  return { observation_id: found.id, target_context_id: context, model, pk: found.pk }
}

const crystalPart = id(10)
const crystalLot = id(110)
const diodePart = id(11)
const diodeLots = [id(111), id(112)]
const stockedPart = id(12)
const stockedLot = id(113)
const fillPart = id(13)
const fillLot = id(114)

const agentLot = (lotId: string, part: string, label: string, extra: object = {}) => ({
  id: lotId,
  label,
  revision: '1',
  contribution_key: id(Number.parseInt(lotId.slice(-4), 16) + 300),
  part_subject_id: part,
  quantity: { mode: 'inherit' as const },
  location: { mode: 'inherit' as const },
  origin: 'agent',
  evidence_observation_ids: [id(Number.parseInt(lotId.slice(-4), 16) + 400)],
  ...extra,
})

const diodeSpec: InventoryPartSpecDto = {
  name: 'Switching diode',
  category: ref(901, 'category'),
  parameters: [],
  manufacturer: { company: ref(909, 'company'), mpn: '1N4148W-7-F' },
  supplier: null,
  tags: [],
}

function captureWith(parts: object[], lots: object[]): CaptureSnapshotDto {
  return {
    ...EMPTY_CAPTURE,
    id: id(1),
    revision: '9',
    target_context_id: context,
    defaults: { location: { mode: 'set', value: ref(913, 'location') } },
    parts,
    lots,
    notes: [],
    observations,
  } as unknown as CaptureSnapshotDto
}

const crystal = {
  id: crystalPart,
  label: '16 MHz crystal',
  revision: '1',
  choice: { mode: 'unset' },
}
const capture = captureWith(
  [
    crystal,
    { id: diodePart, label: 'Diode', revision: '2', choice: { mode: 'create', spec: diodeSpec } },
    {
      id: stockedPart,
      label: 'RES-0144',
      revision: '1',
      choice: { mode: 'set', value: ref(912, 'part') },
    },
    {
      id: fillPart,
      label: 'MCU-0012',
      revision: '1',
      choice: { mode: 'set', value: ref(914, 'part') },
    },
  ],
  [
    agentLot(crystalLot, crystalPart, 'Crystal tray', {
      estimated_quantity: '40',
      quantity_basis: 'two rows of 20',
    }),
    agentLot(diodeLots[0], diodePart, 'Diode reel A'),
    agentLot(diodeLots[1], diodePart, 'Diode reel B', { operator_edited: true }),
    agentLot(stockedLot, stockedPart, 'Resistor strip'),
    agentLot(fillLot, fillPart, 'MCU tube'),
  ],
)

const note = { kind: 'note' as const, note_id: id(800), text_sha256: 'a'.repeat(64) }
const relies = { fields: ['research'], sources: [note] }

const research = (subject: string, values: object) => ({
  schema_version: 'research/1',
  subject_id: subject,
  summary: 'Research found the Part values.',
  sources: [note],
  relies_on: relies,
  ...values,
})
const crystalResearch = research(crystalLot, {
  name: { text: 'HC-49 16 MHz crystal', sources: [note], source_kind: 'label' },
  category: { choice: 'existing', reference: ref(901, 'category'), sources: [note] },
  description: { text: '16 MHz quartz crystal, HC-49/S', sources: [note] },
  parameters: [
    {
      name: 'Frequency',
      value: '16 MHz',
      template: ref(903, 'parameter_template'),
      category_mapping: ref(905, 'category_parameter'),
      sources: [note],
      confidence: 'high',
      source_kind: 'distributor_page',
      pages: [1],
    },
  ],
})
/** Examine's facts record for a lot, each value naming the batch note it read. */
const examineFacts = (subject: string, values: object) => ({
  schema_version: 'examine-facts/1',
  subject_id: subject,
  summary: 'Examine counted the lot.',
  sources: [note],
  relies_on: { fields: ['quantity'], sources: [note] },
  ...values,
})

type Currentness = 'current' | 'stale'
const proposal = (n: number, value: object, state: Currentness = 'current') => ({
  id: id(n),
  message_id: id(n + 1),
  value,
  currentness: state === 'current' ? { state } : { state, reason: 'source_superseded' },
})
const job = (n: number, subject: string, stage: string, proposals: object[]) => ({
  id: id(n),
  // Examine's one job is of the batch, not of a lot.
  subject_id: stage === 'examine' ? null : subject,
  stage,
  state: 'ready',
  proposals,
  questions: [],
})
const processing = (jobs: object[]) =>
  ({ batch_id: id(1), jobs }) as unknown as ProcessingSnapshotDto

const matchLot = (lotId: string, values: object = {}) => ({
  lot_id: lotId,
  identity: { kind: 'examine', proposal_id: id(600) },
  identity_revision: '2',
  state: 'clear',
  generation: '1',
  settled_generation: '1',
  keys: [],
  searchable: true,
  candidates: [],
  waits: [],
  ...values,
})
const decided = (
  lotId: string,
  decision: 'add_stock' | 'fill_gaps',
  part: { pk: string; name: string },
  candidate: object,
) =>
  matchLot(lotId, {
    state: 'decided',
    outcome: {
      schema_version: 'bench-intake-match-outcome/1',
      lot_id: lotId,
      revision: '1',
      basis: { kind: 'decision', decision },
      research:
        decision === 'fill_gaps'
          ? { stage: 'research', mode: 'gaps', fields: ['datasheet'] }
          : { stage: 'research', mode: 'skipped' },
      images: { stage: 'images', mode: 'stock', part_image: true },
    },
    target: { part_pk: part.pk, name: part.name },
    candidates: [
      {
        kind: 'part',
        part: { pk: part.pk, name: part.name, has_image: false },
        verdict: 'exact',
        matched_by: [{ key: { kind: 'mpn', mpn: 'X' }, reason: 'mpn_manufacturer' }],
        missing: [{ kind: 'part_image' }],
        parameters_known: true,
        stock: [],
        ...candidate,
      },
    ],
  })
const match = (lots: object[]) =>
  ({
    batch_id: id(1),
    capture_revision: '9',
    lots,
    questions: [],
  }) as unknown as BatchMatchDto

function project(input: Partial<RecordsInput>): BatchRecordsDto {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: undefined,
    lotGroups: null,
    stageEffects: true,
    ...input,
  })
  validate('BatchRecords', result)
  return result
}

const byKey = (result: BatchRecordsDto, key: string) =>
  result.records.find((record) => record.key === key) as BatchRecordDto

test('Research’s current values fill an agent-made Part as proposed values, each with its stage and source', () => {
  const result = project({
    processing: processing([job(700, crystalLot, 'research', [proposal(710, crystalResearch)])]),
  })
  const part = byKey(result, `part:${crystalPart}`)
  // The Part has no spec yet, so nothing is written until the operator confirms.
  assert.strictEqual(part.state, 'choose')
  const values = part.proposed_values ?? []
  const frequency = values.find((value) => value.field === 'parameter')!
  assert.strictEqual(frequency.value, '16 MHz')
  assert.strictEqual(frequency.label, 'Frequency')
  assert.strictEqual(frequency.step, 'research')
  assert.strictEqual(frequency.proposal_id, id(710))
  assert.strictEqual(frequency.source_kind, 'distributor_page')
  assert.strictEqual(frequency.state, 'proposed')
  assert.deepEqual(
    values.map((value) => [value.field, value.value]),
    [
      ['name', 'HC-49 16 MHz crystal'],
      ['category', 'Crystals'],
      ['description', '16 MHz quartz crystal, HC-49/S'],
      ['parameter', '16 MHz'],
    ],
  )
  // A Part with no spec starts from all of them at once: one `part` edit with the whole spec.
  assert.deepEqual(part.confirm_all, {
    kind: 'part',
    id: crystalPart,
    choice: {
      mode: 'create',
      spec: {
        name: 'HC-49 16 MHz crystal',
        description: '16 MHz quartz crystal, HC-49/S',
        category: ref(901, 'category'),
        parameters: [
          {
            template: ref(903, 'parameter_template'),
            category_mapping: ref(905, 'category_parameter'),
            value: '16 MHz',
          },
        ],
        manufacturer: null,
        supplier: null,
        tags: [],
      },
    },
  })
  assert.strictEqual(frequency.confirm, null)
  assert.match(frequency.blocked ?? '', /Confirm all/)
})

test('each value a new Part has is credited to the current output that gave it, else to a stale one', () => {
  const held = (name: string, description: string) =>
    captureWith(
      [
        {
          ...crystal,
          choice: {
            mode: 'create',
            spec: {
              name,
              description,
              category: ref(901, 'category'),
              parameters: [],
              manufacturer: null,
              supplier: null,
              tags: [],
            },
          },
        },
      ],
      [agentLot(crystalLot, crystalPart, 'Crystal tray')],
    )
  const said = (text: string) => ({ text, confidence: 'medium', sources: [note] })
  const given = (name: string, description: string) =>
    research(crystalLot, { name: said(name), description: said(description) })
  const from = (capture: CaptureSnapshotDto, proposals: object[]) => {
    const { fields } = byKey(
      project({ capture, processing: processing([job(700, crystalLot, 'research', proposals)]) }),
      `part:${crystalPart}`,
    )!
    return ['name', 'description'].map((name) => {
      const { origin } = fields.find((field) => field.name === name)!
      return origin.kind === 'step' ? origin.proposal_id : origin.kind
    })
  }
  const stale = proposal(711, given('Old name', 'Old words.'), 'stale')
  const current = proposal(712, given('New name', 'New words.'))

  assert.deepEqual(from(held('Old name', 'Old words.'), [stale]), [id(711), id(711)])
  assert.deepEqual(from(held('Old name', 'New words.'), [current, stale]), [id(711), id(712)])
  assert.deepEqual(from(held('My name', 'My words.'), [current, stale]), ['operator', 'operator'])
})

test('a value two lots of a Part gave is credited to the one whose output is current', () => {
  const [first, second] = diodeLots as [string, string]
  const said = { text: 'Fast diode', confidence: 'medium', sources: [note] }
  const spec = { ...diodeSpec, name: said.text }
  const result = project({
    capture: captureWith(
      [{ id: diodePart, label: 'Diode', revision: '2', choice: { mode: 'create', spec } }],
      [agentLot(first, diodePart, 'Diode reel A'), agentLot(second, diodePart, 'Diode reel B')],
    ),
    processing: processing([
      job(700, first, 'research', [proposal(711, research(first, { name: said }), 'stale')]),
      job(701, second, 'research', [proposal(712, research(second, { name: said }))]),
    ]),
  })
  const { origin } = byKey(result, `part:${diodePart}`).fields.find(({ name }) => name === 'name')!

  assert.strictEqual(origin.kind === 'step' && origin.proposal_id, id(712))
})

test('confirming makes a proposed value the Part’s own, still credited to the step that proposed it', () => {
  const confirmed = captureWith(
    [
      {
        ...crystal,
        choice: {
          mode: 'create',
          spec: {
            name: 'HC-49 16 MHz crystal',
            category: ref(901, 'category'),
            parameters: [
              {
                template: ref(903, 'parameter_template'),
                category_mapping: ref(905, 'category_parameter'),
                value: '16 MHz',
              },
            ],
            manufacturer: null,
            supplier: null,
            tags: [],
          },
        },
      },
    ],
    [agentLot(crystalLot, crystalPart, 'Crystal tray')],
  )
  const result = project({
    capture: confirmed,
    processing: processing([job(700, crystalLot, 'research', [proposal(710, crystalResearch)])]),
  })
  const part = byKey(result, `part:${crystalPart}`)
  // Only the description is still proposed, as a set_description record edit.
  assert.deepEqual(
    (part.proposed_values ?? []).map((value) => [value.field, value.state, value.confirm]),
    [
      [
        'description',
        'proposed',
        {
          kind: 'record',
          target: { kind: 'part', part_subject_id: crystalPart },
          operation: {
            op: 'set_description',
            value: '16 MHz quartz crystal, HC-49/S',
            base: null,
          },
        },
      ],
    ],
  )
  const parameter = byKey(result, `parameter:${crystalPart}:201`)
  assert.deepEqual(parameter.fields[0].origin, {
    kind: 'step',
    step: 'research',
    proposal_id: id(710),
    source_kind: 'distributor_page',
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
  assert.strictEqual(
    byKey(result, `part:${crystalPart}`).fields.find((f) => f.name === 'category')?.origin.kind,
    'step',
  )
})

test('a proposal never overwrites the operator’s value: it shows beside it as a suggestion', () => {
  const differing = research(diodeLots[0], {
    name: { text: 'Fast switching diode SOD-123', sources: [note] },
    manufacturer: {
      company: { choice: 'existing', reference: ref(909, 'company'), sources: [note] },
      mpn: '1N4148W-7-F',
      sources: [note],
    },
  })
  const result = project({
    processing: processing([job(701, diodeLots[0], 'research', [proposal(720, differing)])]),
  })
  const part = byKey(result, `part:${diodePart}`)
  assert.strictEqual(part.fields.find((field) => field.name === 'name')?.value, 'Switching diode')
  const name = part.proposed_values?.find((value) => value.field === 'name')
  assert.strictEqual(name?.state, 'suggestion')
  assert.deepEqual(name?.confirm, {
    kind: 'record',
    target: { kind: 'part', part_subject_id: diodePart },
    operation: {
      op: 'set_name',
      value: 'Fast switching diode SOD-123',
      base: 'Switching diode',
    },
  })
  // The MPN agrees with the operator's, so nothing is proposed for it.
  assert.strictEqual(
    part.proposed_values?.some((value) => value.field === 'mpn'),
    false,
  )
  // Confirm all fills only what the operator hasn't set, so it changes nothing here.
  assert.strictEqual(part.confirm_all, undefined)
})

test('a confirmed MPN differing from the lot’s merged identity is flagged as an identity correction', () => {
  const differing = research(diodeLots[0], {
    manufacturer: {
      company: { choice: 'existing', reference: ref(909, 'company'), sources: [note] },
      mpn: '1N4148WS-7-F',
      sources: [note],
    },
  })
  const result = project({
    processing: processing([job(701, diodeLots[0], 'research', [proposal(720, differing)])]),
    match: match([
      matchLot(diodeLots[0], {
        merged: [{ field: 'mpn', value: '1N4148W-7-F', stage: 'examine', proposal_id: id(600) }],
      }),
    ]),
  })
  const mpn = byKey(result, `part:${diodePart}`).proposed_values?.find(
    (value) => value.field === 'mpn',
  )
  assert.strictEqual(mpn?.state, 'suggestion')
  assert.strictEqual(mpn?.identity_correction, true)
  assert.deepEqual(mpn?.confirm, {
    kind: 'record',
    target: { kind: 'manufacturer_part', part_subject_id: diodePart },
    operation: {
      op: 'set_mpn',
      company: ref(909, 'company'),
      mpn: '1N4148WS-7-F',
      base: diodeSpec.manufacturer,
    },
  })
})

test('the merged identity proposes an MPN with the observed company its maker names', () => {
  const blank = captureWith(
    [
      {
        id: diodePart,
        label: 'Diode',
        revision: '2',
        choice: { mode: 'create', spec: { ...diodeSpec, manufacturer: null } },
      },
    ],
    [agentLot(diodeLots[0], diodePart, 'Diode reel A')],
  )
  const result = project({
    capture: blank,
    match: match([
      matchLot(diodeLots[0], {
        merged: [
          { field: 'mpn', value: '1N4148W-7-F', stage: 'research', proposal_id: id(730) },
          {
            field: 'manufacturer',
            value: 'Diodes Incorporated',
            stage: 'research',
            proposal_id: id(730),
          },
        ],
      }),
    ]),
  })
  const mpn = byKey(result, `part:${diodePart}`).proposed_values?.find(
    (value) => value.field === 'mpn',
  )
  assert.strictEqual(mpn?.step, 'research')
  assert.strictEqual(mpn?.via, 'match')
  assert.strictEqual(mpn?.proposal_id, id(730))
  assert.strictEqual(mpn?.identity_correction, undefined)
  assert.deepEqual(mpn?.confirm, {
    kind: 'record',
    target: { kind: 'manufacturer_part', part_subject_id: diodePart },
    operation: { op: 'set_mpn', company: ref(909, 'company'), mpn: '1N4148W-7-F', base: null },
  })
})

describe('an accepted MPN and manufacturer', () => {
  const lot = diodeLots[0]!
  const held = '1N4148W-7-F'
  const maker = 'Diodes Incorporated'
  const observations = { kind: 'observation_set' as const, lot_id: lot, version: '1' }
  const reference = { kind: 'note' as const, note_id: note.note_id }
  const identity = (mpn: string, manufacturer: string, second?: string) =>
    examineIdentity({
      subject_id: lot,
      sources: [note],
      relies_on: { fields: ['identity'], sources: [note, observations] },
      markings: [{ observation_id: id(511), text: [mpn] }],
      candidates: [
        { mpn, manufacturer, confidence: 'high', sources: [reference] },
        ...(second
          ? [{ mpn: second, manufacturer, confidence: 'low' as const, sources: [reference] }]
          : []),
      ],
    })
  const said = { confidence: 'medium' as const, sources: [note] }
  const researched = (mpn: string) =>
    research(lot, {
      manufacturer: {
        company: { choice: 'existing', reference: ref(909, 'company'), ...said },
        mpn,
        ...said,
      },
    })

  const amendment = (manufacturer: string) => ({
    schema_version: 'research-identity/1' as const,
    subject_id: lot,
    summary: 'Research read the maker’s datasheet.',
    sources: [note],
    relies_on: {
      fields: ['identity' as const],
      sources: [{ kind: 'proposal' as const, proposal_id: id(711) }],
    },
    resolution: 'resolved' as const,
    manufacturer,
    manufacturer_evidence: said,
  })
  type Output = ProcessingSnapshotDto['jobs'][number]['proposals'][number]
  const published = (n: number, value: object, stale?: true) =>
    proposal(n, value, stale ? 'stale' : 'current') as Output

  interface World {
    /** Examine's identities, newest first: all but one in force are stale. */
    identities: { mpn: string; maker: string; second?: string; stale?: true }[]
    /** The MPN Research gives, from a session before the lot was started fresh. */
    research?: string
    /** The maker Research's amendment gives. */
    refined?: { maker: string; stale?: true }
  }

  /** Who the two are credited to, and the MPNs offered. */
  function read({ identities, refined, research: given }: World) {
    const outputs = identities.map((item, index) => ({ ...item, id: id(711 + index) }))
    // Match merges the identity in force, and gives none when that is stale.
    const inForce = outputs.find(({ stale }) => !stale)
    const merged = inForce && [
      { field: 'mpn', value: inForce.mpn, stage: 'examine', proposal_id: inForce.id },
      { field: 'manufacturer', value: inForce.maker, stage: 'examine', proposal_id: inForce.id },
    ]
    const spec = { ...diodeSpec, manufacturer: { company: ref(909, 'company'), mpn: held } }
    const result = project({
      capture: captureWith(
        [{ id: diodePart, label: 'Diode', revision: '2', choice: { mode: 'create', spec } }],
        [agentLot(lot, diodePart, 'Diode reel A')],
      ),
      match: match([
        matchLot(lot, {
          identity: { kind: 'examine', proposal_id: (inForce ?? outputs[0]!).id },
          ...(merged ? { merged } : {}),
        }),
      ]),
      processing: processing([
        processingJob({
          id: id(700),
          attempt_id: id(1700),
          subject_id: null,
          stage: 'examine',
          state: 'ready',
          can_cancel: false,
          proposals: outputs.map(({ mpn, maker: named, second, stale }, index) =>
            published(711 + index, identity(mpn, named, second), stale),
          ),
        }),
        processingJob({
          id: id(701),
          attempt_id: id(1701),
          subject_id: lot,
          state: 'ready',
          can_cancel: false,
          proposals: [
            ...(given ? [published(720, researched(given))] : []),
            ...(refined ? [published(724, amendment(refined.maker), refined.stale)] : []),
          ],
        }),
      ]),
    })
    const origins = ['mpn', 'company'].map((name) => {
      const { origin } = byKey(result, `manufacturer_part:${diodePart}`).fields.find(
        (field) => field.name === name,
      )!
      return origin.kind === 'step' ? [origin.proposal_id, origin.confidence] : origin.kind
    })
    const values = byKey(result, `part:${diodePart}`).proposed_values ?? []
    return { origins, offered: values.map(({ value, proposal_id: from }) => [value, from]) }
  }

  test('stay credited once the identity that gave them is stale', () => {
    const { offered, origins } = read({ identities: [{ mpn: held, maker, stale: true }] })

    assert.deepEqual(origins, [
      [id(711), 'high'],
      [id(711), 'high'],
    ])
    assert.isEmpty(offered)
  })

  test('stay credited beside a later identity, which offers what it changes', () => {
    const { offered, origins } = read({
      identities: [
        { mpn: 'BAV99', maker },
        { mpn: held, maker, stale: true },
      ],
    })

    assert.deepEqual(origins, [
      [id(712), 'high'],
      [id(711), 'high'],
    ])
    assert.deepEqual(offered, [['BAV99', id(711)]])
  })

  test('stay credited to Examine when Research gives another MPN', () => {
    const { offered, origins } = read({
      identities: [{ mpn: held, maker }],
      research: 'BAV99',
    })

    assert.deepEqual(origins, [
      [id(711), 'high'],
      [id(720), 'medium'],
    ])
    assert.deepEqual(offered, [['BAV99', id(720)]])
  })

  test('stay credited when Research refined the maker and both then went stale', () => {
    const { origins } = read({
      identities: [{ mpn: held, maker: 'Diodes', stale: true }],
      refined: { maker, stale: true },
    })

    assert.deepEqual(origins, [
      [id(711), 'high'],
      [id(724), 'medium'],
    ])
  })

  test('are credited to Examine when the operator chose its second candidate', () => {
    const { origins } = read({ identities: [{ mpn: 'BAV99', maker, second: held }] })

    assert.deepEqual(origins, [
      [id(711), 'low'],
      [id(711), 'high'],
    ])
  })

  test('are the operator’s where the lot was never given that maker', () => {
    const vishay = { mpn: held, maker: 'Vishay', stale: true as const }

    assert.deepEqual(read({ identities: [vishay] }).origins, ['operator', 'operator'])
    // The operator corrected the MPN and kept the maker.
    assert.deepEqual(read({ identities: [{ mpn: 'BAV99', maker, stale: true }] }).origins, [
      'operator',
      [id(711), 'high'],
    ])
  })
})

describe('the maker Match names, among the companies the batch has read', () => {
  const agreed = 'National Semiconductor'
  const said = { sources: [note], confidence: 'medium' }
  const supplierOnly = { ...ref(909, 'company'), observation_id: id(960), pk: '63' }
  /** What Research gives as a lot's maker; `supplier_only` is a company the batch holds as one. */
  const given = {
    none: null,
    proposed_new: { choice: 'proposed_new', name: agreed, reason: 'It may be another.', ...said },
    supplier_only: { choice: 'existing', reference: supplierOnly, ...said },
  }

  /**
   * The company a Part's proposed MPN goes under, or undefined when the operator must choose.
   * `outputs` holds the makers in what Research published for each of the Part's lots, newest first.
   */
  function filled(
    makers: Record<number, string>,
    outputs: (keyof typeof given)[][] = [],
    named: (string | null)[] = [agreed, agreed],
  ) {
    const lots = [diodeLots[0], diodeLots[1]]
    const blank = captureWith(
      [
        {
          id: diodePart,
          label: 'Diode',
          revision: '2',
          choice: { mode: 'create', spec: { ...diodeSpec, manufacturer: null } },
        },
      ],
      lots.map((lot, index) => agentLot(lot, diodePart, `Reel ${index}`)),
    )
    const like = blank.observations.find(({ model }) => model === 'company')!
    const company = (observationId: string, pk: string, label: string, manufacturer = true) => ({
      ...like,
      id: observationId,
      pk,
      label,
      mapping: { kind: 'company' as const, manufacturer, supplier: !manufacturer },
    })
    const observations = [
      ...blank.observations,
      company(supplierOnly.observation_id, supplierOnly.pk, agreed, false),
      ...Object.entries(makers).map(([pk, label], index) => company(id(950 + index), pk, label)),
    ]
    const jobs = outputs.map((published, index) => {
      const lot = lots[index]!
      const proposals = published.map((output, order) => {
        const maker = given[output]
        const manufacturer = { company: maker, mpn: 'NMC27C16Q', ...said }
        const value = research(lot, maker ? { manufacturer } : {}) as typeof crystalResearch
        validate('ResearchV1', value)
        return proposal(710 + index * 10 + order, value, order ? 'stale' : 'current')
      })
      return job(700 + index, lot, 'research', proposals)
    })
    const merged = (maker: string | null) =>
      [
        { field: 'mpn' as const, value: 'NMC27C16Q', stage: 'examine' as const },
        ...(maker
          ? [{ field: 'manufacturer' as const, value: maker, stage: 'examine' as const }]
          : []),
      ].map((field) => ({ ...field, proposal_id: id(730) }))
    const result = project({
      capture: { ...blank, observations },
      processing: processing(jobs),
      match: match(
        lots.map((lot, index) => matchLot(lot, { merged: merged(named[index] ?? null) })),
      ),
    })
    const mpn = byKey(result, `part:${diodePart}`).proposed_values?.find(
      ({ field }) => field === 'mpn',
    )
    assert.strictEqual(mpn?.value, 'NMC27C16Q')
    const operation = mpn?.confirm?.kind === 'record' ? mpn.confirm.operation : undefined
    const chosen = operation && 'company' in operation ? operation.company : undefined
    return chosen && 'pk' in chosen ? chosen.pk : undefined
  }

  test('one that differs only by an ending is filled in', () => {
    assert.strictEqual(filled({ 72: 'National Semiconductor Corporation' }), '72')
    assert.strictEqual(
      filled({ 71: 'National Instruments', 72: agreed }, [['none', 'none'], ['none']]),
      '72',
    )
  })

  test('one that only starts the same is not', () => {
    assert.isUndefined(filled({ 71: 'National Instruments' }))
  })

  test('two of the same name are left to the operator', () => {
    assert.isUndefined(filled({ 72: agreed, 73: 'National Semiconductor Ltd' }))
  })

  test('two lots’ makers must name the same one', () => {
    const both = { 71: 'National Instruments', 72: agreed }
    const other = 'National Instruments'
    assert.isUndefined(filled(both, [], [agreed, other]))
    assert.isUndefined(filled(both, [], [other, agreed]))
    assert.isUndefined(filled({ 72: agreed }, [], [agreed, other]))
    assert.isUndefined(filled({ 72: agreed }, [], [other, agreed]))
    assert.strictEqual(filled(both, [], [agreed, 'National Semiconductor Corp']), '72')
    assert.isUndefined(filled({ 72: 'Acme' }, [], ['Acme Semiconductor', 'Acme Electronics']))
    assert.strictEqual(filled({ 72: 'Acme' }, [], ['Acme Semiconductor', 'Acme']), '72')
  })

  test('it goes only with the MPN of a lot that names it', () => {
    assert.strictEqual(filled({ 72: agreed }, [], [agreed, null]), '72')
    assert.isUndefined(filled({ 72: agreed }, [], [null, agreed]))
  })

  test('none is, while the newest Research output of any lot of the Part gives a maker', () => {
    for (const own of ['proposed_new', 'supplier_only'] as const) {
      assert.isUndefined(filled({ 72: agreed }, [[own]]), own)
      assert.isUndefined(filled({ 72: agreed }, [[own], ['none']]), own)
      assert.isUndefined(filled({ 72: agreed }, [['none'], [own]]), own)
      assert.isUndefined(filled({ 72: agreed }, [[own, 'none']]), own)
      // What Research published since gives none, and only its newest output counts.
      assert.strictEqual(filled({ 72: agreed }, [['none', own]]), '72', own)
    }
  })
})

test('a proposed category, manufacturer and parameter keep Research’s reasons, at full length', () => {
  const reason = 'The other crystals are here.'
  // The longest a proposal can give, which the read must still carry.
  const chosen = 'x'.repeat(2048)
  const [frequency] = (crystalResearch as unknown as { parameters: object[] }).parameters
  const reasoned = research(crystalLot, {
    category: { choice: 'existing', reference: ref(901, 'category'), sources: [note], reason },
    parameters: [{ ...frequency, chosen_because: chosen }],
    manufacturer: {
      company: {
        choice: 'existing',
        reference: ref(909, 'company'),
        sources: [note],
        confidence: 'high',
        reason: 'The logo is theirs.',
      },
      mpn: 'HC49-16',
      sources: [note],
      confidence: 'high',
    },
  })
  const result = project({
    processing: processing([
      job(700, crystalLot, 'research', [proposal(710, reasoned as typeof crystalResearch)]),
    ]),
  })
  const values = byKey(result, `part:${crystalPart}`).proposed_values
  const said = (field: string) => values?.find((value) => value.field === field)
  assert.strictEqual(said('category')?.stated_reason, reason)
  assert.strictEqual(said('parameter')?.stated_reason, chosen)
  assert.strictEqual(said('mpn')?.manufacturer?.stated_reason, 'The logo is theirs.')
  validate('BatchRecords', result)
})

test('a stale proposal fills no proposed value', () => {
  const result = project({
    processing: processing([
      job(700, crystalLot, 'research', [proposal(710, crystalResearch, 'stale')]),
    ]),
  })
  const part = byKey(result, `part:${crystalPart}`)
  assert.strictEqual(part.proposed_values, undefined)
  assert.strictEqual(part.confirm_all, undefined)
})

test('Examine’s estimate is a proposed quantity tied to its facts, withdrawn once they go stale', () => {
  const facts = examineFacts(crystalLot, {
    quantity: {
      value: '40',
      basis: 'two rows of 20',
      confidence: 'medium',
      sources: [{ kind: 'note', note_id: id(800) }],
    },
  })
  const current = project({
    processing: processing([job(702, crystalLot, 'examine', [proposal(740, facts)])]),
  })
  const stock = byKey(current, `stock_item:${crystalLot}`)
  const proposed = stock.proposed_values?.find((value) => value.field === 'quantity')
  assert.deepEqual(stock.fields[0], {
    name: 'quantity',
    value: '40',
    origin: {
      kind: 'estimate',
      step: 'examine',
      proposal_id: id(740),
      confidence: 'medium',
      sources: proposed?.sources,
      stated_reason: 'two rows of 20',
    },
  })
  assert.strictEqual(proposed?.step, 'examine')
  assert.strictEqual(proposed?.confidence, 'medium')
  assert.deepEqual(proposed?.sources?.entries, [{ kind: 'note', note_id: id(800) }])
  assert.deepEqual(proposed?.confirm, {
    kind: 'lot',
    id: crystalLot,
    quantity: { mode: 'set', value: '40' },
  })

  const stale = project({
    processing: processing([job(702, crystalLot, 'examine', [proposal(740, facts, 'stale')])]),
  })
  const withdrawn = byKey(stale, `stock_item:${crystalLot}`)
  assert.deepEqual(withdrawn.fields[0], {
    name: 'quantity',
    value: null,
    origin: { kind: 'operator' },
  })
  assert.strictEqual(withdrawn.decision?.code, 'quantity_required')
  assert.strictEqual(withdrawn.proposed_values, undefined)
})

test('an edited lot’s identified label shows as a suggestion to confirm', () => {
  const result = project({
    match: match([
      matchLot(diodeLots[1], {
        label_suggestion: { label: '1N4148W-7-F diodes (TK-1N4148)', proposal_id: id(731) },
      }),
    ]),
  })
  const label = byKey(result, `stock_item:${diodeLots[1]}`).proposed_values?.[0]
  assert.strictEqual(label?.field, 'label')
  assert.strictEqual(label?.state, 'suggestion')
  assert.strictEqual(label?.step, 'research')
  assert.deepEqual(label?.confirm, {
    kind: 'lot',
    id: diodeLots[1],
    label: '1N4148W-7-F diodes (TK-1N4148)',
  })
})

test('an existing-Part target shows its decision, and a confirmed Part image is one approval can set', () => {
  const result = project({
    match: match([decided(stockedLot, 'add_stock', { pk: '144', name: 'RES-0144' }, {})]),
    partImages: [{ lotId: stockedLot, versionId: id(783) }],
  })
  const part = byKey(result, `part:${stockedPart}`)
  assert.strictEqual(part.state, 'exists')
  assert.deepEqual(part.match_target, {
    decision: 'add_stock',
    part_pk: '144',
    name: 'RES-0144',
    lot_ids: [stockedLot],
  })
  assert.deepEqual(part.fills, [
    {
      kind: 'part_image',
      label: 'Part image',
      state: 'ready',
      detail: 'One approval sets the confirmed image on RES-0144.',
    },
  ])
  assert.strictEqual(part.unsupported, undefined)

  const unconfirmed = byKey(
    project({
      match: match([decided(stockedLot, 'add_stock', { pk: '144', name: 'RES-0144' }, {})]),
    }),
    `part:${stockedPart}`,
  )
  assert.strictEqual(unconfirmed.fills?.[0].state, 'needs_confirmation')
})

test('a confirmed datasheet fills what’s missing, while a description change stays not supported yet', () => {
  const gaps = research(fillLot, {
    description: { text: 'A new description for MCU-0012', sources: [note] },
    datasheet: { url: 'https://example.com/mcu.pdf', sources: [note] },
  })
  const result = project({
    processing: processing([job(703, fillLot, 'research', [proposal(750, gaps)])]),
    match: match([
      decided(
        fillLot,
        'fill_gaps',
        { pk: '12', name: 'MCU-0012' },
        {
          part: { pk: '12', name: 'MCU-0012', has_image: true },
          missing: [{ kind: 'datasheet' }],
        },
      ),
    ]),
    datasheets: [{ subjectId: fillLot, versionId: id(999) }],
  })
  const part = byKey(result, `part:${fillPart}`)
  assert.deepEqual(part.fills, [
    {
      kind: 'datasheet',
      label: 'Datasheet',
      state: 'ready',
      detail: 'One approval adds the confirmed datasheet to MCU-0012.',
    },
  ])
  assert.deepEqual(part.unsupported, [
    {
      field: 'description',
      value: 'A new description for MCU-0012',
      why: 'Changing fields of an existing Part is not supported yet.',
      reason: null,
      nearest: 'Edit MCU-0012 in InvenTree.',
    },
  ])
})

test('a matched Part’s stock location is proposed with its reason', () => {
  const result = project({
    processing: processing([]),
    match: match([
      decided(
        stockedLot,
        'add_stock',
        { pk: '144', name: 'RES-0144' },
        { stock_locations: [{ pk: '44' }] },
      ),
    ]),
  })
  const proposed = byKey(result, 'location:proposed:44')
  assert.strictEqual(proposed.state, 'choose')
  assert.deepEqual(proposed.lot_ids, [stockedLot])
  assert.deepEqual(proposed.mapped, { model: 'location', pk: '44' })
  assert.deepEqual(proposed.location_proposal, {
    pk: '44',
    target_context_id: context,
    reasons: [{ lot_id: stockedLot, reason: 'from RES-0144’s existing stock', part_pk: '144' }],
    observation_id: null,
  })
  // A lot whose location Capture already holds is not proposed one.
  const set = captureWith(capture.parts as unknown as object[], [
    agentLot(stockedLot, stockedPart, 'Resistor strip', {
      location: { mode: 'set', value: ref(913, 'location') },
    }),
  ])
  const kept = project({
    capture: set,
    match: match([
      decided(
        stockedLot,
        'add_stock',
        { pk: '144', name: 'RES-0144' },
        { stock_locations: [{ pk: '44' }] },
      ),
    ]),
  })
  assert.strictEqual(
    kept.records.some((record) => record.key === 'location:proposed:44'),
    false,
  )
})

test('an agent-made lot with no Part yet gets a proposed Part, which Confirm all starts and links', () => {
  const unlinked = captureWith(
    [],
    [agentLot(crystalLot, null as unknown as string, 'Crystal tray')],
  )
  const result = project({
    capture: unlinked,
    processing: processing([job(700, crystalLot, 'research', [proposal(710, crystalResearch)])]),
  })
  const proposed = byKey(result, `part:proposed:${crystalLot}`)
  assert.strictEqual(proposed.label, 'HC-49 16 MHz crystal')
  assert.strictEqual(proposed.state, 'choose')
  assert.deepEqual(proposed.lot_ids, [crystalLot])
  assert.strictEqual(proposed.confirm_all?.kind, 'start_part')
  assert.deepEqual(
    proposed.confirm_all?.kind === 'start_part' ? proposed.confirm_all.lot_ids : null,
    [crystalLot],
  )
  // Without typed outputs there is nothing to propose, and no record.
  assert.strictEqual(
    project({ capture: unlinked }).records.some((record) =>
      record.key.startsWith('part:proposed:'),
    ),
    false,
  )
})

test('a fill-what’s-missing lot lists each missing key parameter, ready once the operator confirms it', () => {
  const gaps = research(fillLot, {
    parameters: [
      {
        name: 'Flash',
        value: '32 KB',
        template: ref(903, 'parameter_template'),
        category_mapping: ref(905, 'category_parameter'),
        confidence: 'high',
        sources: [note],
      },
    ],
  })
  const decision = decided(
    fillLot,
    'fill_gaps',
    { pk: '12', name: 'MCU-0012' },
    {
      part: { pk: '12', name: 'MCU-0012', has_image: true },
      missing: [
        { kind: 'parameter', template: '201', name: 'Flash' },
        { kind: 'parameter', template: '202', name: 'RAM' },
      ],
    },
  )
  const input = {
    processing: processing([job(703, fillLot, 'research', [proposal(750, gaps)])]),
    match: match([decision]),
  }
  const waiting = byKey(project(input), `part:${fillPart}`).fills ?? []
  assert.deepEqual(
    waiting.map((fill) => [fill.label, fill.state, fill.template_pk, fill.proposed?.value ?? null]),
    [
      ['Flash', 'needs_confirmation', '201', '32 KB'],
      ['RAM', 'needs_confirmation', '202', null],
    ],
  )
  // Research's value carries its level and sources summary, as a proposed value does.
  assert.strictEqual(waiting[0].proposed?.confidence, 'high')
  assert.deepEqual(
    [waiting[0].proposed?.sources?.count, waiting[0].proposed?.sources?.kinds],
    [1, [{ kind: 'note', count: 1 }]],
  )
  const confirmed = byKey(
    project({
      ...input,
      fillConfirmations: [
        {
          lot_id: fillLot,
          part_pk: '12',
          template_pk: '202',
          value: '2 KB',
          source: { kind: 'operator' },
        },
        // Another Part's confirmation doesn't count for this decision.
        {
          lot_id: fillLot,
          part_pk: '13',
          template_pk: '201',
          value: '8 KB',
          source: { kind: 'operator' },
        },
      ],
    }),
    `part:${fillPart}`,
  ).fills!
  assert.strictEqual(confirmed[0].state, 'needs_confirmation')
  assert.strictEqual(confirmed[1].state, 'ready')
  assert.deepEqual(confirmed[1].confirmed, { value: '2 KB', source: { kind: 'operator' } })
})

test('a shared Part lists each lot’s fills, whichever lot comes first', () => {
  const secondLot = id(115)
  const mcu = { pk: '12', name: 'MCU-0012' }
  const lacking = {
    part: { pk: '12', name: 'MCU-0012', has_image: true },
    missing: [{ kind: 'datasheet' }, { kind: 'parameter', template: '201', name: 'Flash' }],
  }
  const gaps = research(secondLot, {
    datasheet: { url: 'https://example.com/mcu.pdf', sources: [note] },
    parameters: [
      {
        name: 'Flash',
        value: '32 KB',
        template: ref(903, 'parameter_template'),
        category_mapping: ref(905, 'category_parameter'),
        sources: [note],
      },
    ],
  })
  const plain = decided(fillLot, 'add_stock', mcu, { part: lacking.part })
  const filling = decided(secondLot, 'fill_gaps', mcu, lacking)
  const lotsFor = (order: string[]) =>
    order.map((lotId) => agentLot(lotId, fillPart, lotId === fillLot ? 'MCU tube' : 'MCU tray'))
  for (const order of [
    [fillLot, secondLot],
    [secondLot, fillLot],
  ]) {
    const result = project({
      capture: captureWith(capture.parts as unknown as object[], lotsFor(order)),
      processing: processing([job(703, secondLot, 'research', [proposal(750, gaps)])]),
      match: match(order.map((lotId) => (lotId === fillLot ? plain : filling))),
    })
    const fills = byKey(result, `part:${fillPart}`).fills ?? []
    assert.deepEqual(
      fills.map((fill) => [
        fill.kind,
        fill.state,
        fill.lot_id ?? null,
        fill.proposed?.value ?? null,
      ]),
      [
        ['datasheet', 'needs_file', null, null],
        ['parameter', 'needs_confirmation', secondLot, '32 KB'],
      ],
      `lots in order ${order.join(', ')}`,
    )
  }
})

test('a Part offers to fetch a datasheet Research has only an address for, until one is chosen', () => {
  const url = 'https://example.com/crystal.pdf'
  const input = (values: object, more: Partial<RecordsInput> = {}) => ({
    processing: processing([
      job(700, crystalLot, 'research', [
        proposal(701, research(crystalLot, { datasheet: { sources: [note], ...values } })),
      ]),
    ]),
    match: match([matchLot(crystalLot)]),
    fetchedCopies: new Map(),
    ...more,
  })
  const offered = (values: object, more?: Partial<RecordsInput>) =>
    byKey(project(input(values, more)), `part:${crystalPart}`).datasheet_fetch

  assert.deepEqual(offered({ url }), { lot_id: crystalLot, url })
  const copy = { evidence_id: id(850), state: 'usable' as const }
  assert.deepEqual(offered({ url }, { fetchedCopies: new Map([[url, copy]]) }), {
    lot_id: crystalLot,
    url,
    copy,
  })
  // Nothing to fetch: a file already chosen, a file Research found itself, or no media to keep it.
  assert.equal(
    offered({ url }, { datasheets: [{ subjectId: crystalPart, versionId: id(999) }] }),
    undefined,
  )
  assert.equal(
    offered({ url }, { datasheets: [{ subjectId: crystalLot, versionId: id(999) }] }),
    undefined,
  )
  assert.equal(offered({ url, version: { evidence_id: id(860), version_id: id(861) } }), undefined)
  assert.equal(offered({ url }, { fetchedCopies: undefined }), undefined)
  // “No attachment” answers it. A photo doesn't, and the lot has no such choice of its own.
  const choice = (subject: string, mode: 'selected' | 'declined') => ({
    partAttachments: new Map([[subject, mode]]),
  })
  assert.equal(offered({ url }, choice(crystalPart, 'declined')), undefined)
  assert.deepEqual(offered({ url }, choice(crystalPart, 'selected')), { lot_id: crystalLot, url })
  assert.deepEqual(offered({ url }, choice(crystalLot, 'declined')), { lot_id: crystalLot, url })
})

test('an existing Part offers it only where the file has somewhere to go', () => {
  const url = 'https://example.com/mcu.pdf'
  const mcu = { pk: '12', name: 'MCU-0012' }
  const part = { pk: '12', name: 'MCU-0012', has_image: true }
  const offered = (decision: object, more: Partial<RecordsInput> = {}) =>
    byKey(
      project({
        capture: captureWith(capture.parts as unknown as object[], [
          agentLot(fillLot, fillPart, 'MCU tube'),
        ]),
        processing: processing([
          job(702, fillLot, 'research', [
            proposal(703, research(fillLot, { datasheet: { url, sources: [note] } })),
          ]),
        ]),
        match: match([decision]),
        fetchedCopies: new Map(),
        ...more,
      }),
      `part:${fillPart}`,
    ).datasheet_fetch

  const lacking = { part, missing: [{ kind: 'datasheet' }] }
  assert.deepEqual(offered(decided(fillLot, 'fill_gaps', mcu, lacking)), { lot_id: fillLot, url })
  const stocked = decided(fillLot, 'add_stock', mcu, { part })
  assert.equal(offered(stocked), undefined)
  const chosen = {
    lot_id: fillLot,
    part_pk: '12',
    role: 'manufacturer' as const,
    choice: { company: ref(909, 'company'), number: 'MCU-12' },
  }
  assert.deepEqual(offered(stocked, { companyParts: [chosen] }), { lot_id: fillLot, url })
})

test('a datasheet that is only an address needs a file until the Part’s attachment is chosen', () => {
  const mcu = { pk: '12', name: 'MCU-0012' }
  const lacking = {
    part: { ...mcu, has_image: true },
    missing: [{ kind: 'datasheet' }],
  }
  const datasheet = { url: 'https://example.com/mcu.pdf', sources: [note] }
  const fills = (more: Partial<RecordsInput>) =>
    (
      byKey(
        project({
          processing: processing([
            job(702, fillLot, 'research', [proposal(703, research(fillLot, { datasheet }))]),
          ]),
          match: match([decided(fillLot, 'fill_gaps', mcu, lacking)]),
          ...more,
        }),
        `part:${fillPart}`,
      ).fills ?? []
    ).map(({ state, detail }) => [state, detail])

  assert.deepEqual(fills({}), [
    [
      'needs_file',
      'Research found only a web address for the datasheet. Use Fetch PDF on this record or add the PDF in Capture, then choose it as the attachment under “Edit shared Part” in Lots. Or choose “No attachment for this Part” there.',
    ],
  ])
  const chosen = [{ subjectId: fillPart, versionId: id(999) }]
  const [[ready] = []] = fills({ datasheets: chosen })
  assert.equal(ready, 'ready')
  const large = (kind: 'original' | 'derived') => new Map([[id(999), kind]])
  assert.deepEqual(fills({ datasheets: chosen, largeVersions: large('original') }), [
    [
      'needs_file',
      'The PDF chosen is over 10 MiB, the most InvenTree takes. Cut out the pages you need in Capture, then choose them instead.',
    ],
  ])
  assert.match(
    fills({ datasheets: chosen, largeVersions: large('derived') })[0]?.[1] ?? '',
    /Cut fewer pages in Capture/,
  )
  const copy = { evidence_id: id(850), state: 'usable' as const, too_large: true as const }
  const [[waiting, advice] = []] = fills({ fetchedCopies: new Map([[datasheet.url, copy]]) })
  assert.equal(waiting, 'needs_file')
  assert.match(advice ?? '', /^The datasheet was fetched, but it is over 10 MiB.*Cut out the pages/)
  assert.deepEqual(fills({ partAttachments: new Map([[fillPart, 'selected']]) }), [
    [
      'needs_confirmation',
      'Choose the datasheet PDF as the attachment under “Edit shared Part” in Lots, to confirm it.',
    ],
  ])
  assert.deepEqual(fills({ partAttachments: new Map([[fillPart, 'declined']]) }), [])
})

test('a fill names the datasheet another lot of its Part found, as its record offers it', () => {
  const stockLot = id(115)
  const mcu = { pk: '12', name: 'MCU-0012' }
  const part = { ...mcu, has_image: true }
  const url = 'https://example.com/mcu.pdf'
  // Decided or not, the other lot is the Part's, as preparation's block takes it.
  for (const other of [decided(stockLot, 'add_stock', mcu, { part }), matchLot(stockLot)]) {
    const record = byKey(
      project({
        capture: captureWith(capture.parts as unknown as object[], [
          agentLot(fillLot, fillPart, 'MCU tube'),
          agentLot(stockLot, fillPart, 'MCU reel'),
        ]),
        processing: processing([
          job(702, stockLot, 'research', [
            proposal(703, research(stockLot, { datasheet: { url, sources: [note] } })),
          ]),
        ]),
        match: match([
          decided(fillLot, 'fill_gaps', mcu, { part, missing: [{ kind: 'datasheet' }] }),
          other,
        ]),
        fetchedCopies: new Map(),
      }),
      `part:${fillPart}`,
    )
    assert.deepEqual(record.datasheet_fetch, { lot_id: stockLot, url })
    assert.match(record.fills?.[0]?.detail ?? '', /Use Fetch PDF/)
  }
})

test('two lots filling one shared Part each show their own confirmed parameter, in either order', () => {
  const secondLot = id(115)
  const mcu = { pk: '12', name: 'MCU-0012' }
  const lacking = {
    part: { pk: '12', name: 'MCU-0012', has_image: true },
    missing: [{ kind: 'parameter', template: '201', name: 'Flash' }],
  }
  const confirmation = (lotId: string, value: string) => ({
    lot_id: lotId,
    part_pk: '12',
    template_pk: '201',
    value,
    source: { kind: 'operator' as const },
  })
  for (const order of [
    [fillLot, secondLot],
    [secondLot, fillLot],
  ]) {
    const result = project({
      capture: captureWith(
        capture.parts as unknown as object[],
        order.map((lotId) => agentLot(lotId, fillPart, lotId)),
      ),
      match: match(order.map((lotId) => decided(lotId, 'fill_gaps', mcu, lacking))),
      fillConfirmations: [confirmation(fillLot, '32 KB'), confirmation(secondLot, '64 KB')],
    })
    const fills = byKey(result, `part:${fillPart}`).fills ?? []
    assert.deepEqual(
      fills
        .map((fill) => [fill.lot_id, fill.state, fill.confirmed?.value])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        [fillLot, 'ready', '32 KB'],
        [secondLot, 'ready', '64 KB'],
      ],
      `lots in order ${order.join(', ')}`,
    )
  }
})

test('a Match decision for another Part than the record’s is never shown on it', () => {
  // The lot's decision targets Part 999, but Capture's Part for it is RES-0144 (144).
  const result = project({
    match: match([
      decided(
        stockedLot,
        'add_stock',
        { pk: '999', name: 'Other part' },
        { stock_locations: [{ pk: '44' }] },
      ),
    ]),
    partImages: [{ lotId: stockedLot, versionId: id(783) }],
  })
  const part = byKey(result, `part:${stockedPart}`)
  assert.deepEqual(part.mapped, { model: 'part', pk: '144' })
  assert.strictEqual(part.match_target, undefined)
  assert.strictEqual(part.fills, undefined)
  // Nor are that Part's stock locations proposed for the lot.
  assert.strictEqual(
    result.records.some((record) => record.key === 'location:proposed:44'),
    false,
  )
})

test('a confirmed Part image or fill on a deployment that can’t apply it says so, not that approval applies it', () => {
  const input = {
    match: match([
      decided(
        fillLot,
        'fill_gaps',
        { pk: '12', name: 'MCU-0012' },
        {
          missing: [{ kind: 'part_image' }, { kind: 'parameter', template: '201', name: 'Flash' }],
        },
      ),
    ]),
    partImages: [{ lotId: fillLot, versionId: id(783) }],
    fillConfirmations: [
      {
        lot_id: fillLot,
        part_pk: '12',
        template_pk: '201',
        value: '32 KB',
        source: { kind: 'operator' as const },
      },
    ],
  }
  const states = (stageEffects: boolean) =>
    (byKey(project({ ...input, stageEffects }), `part:${fillPart}`).fills ?? []).map((fill) => [
      fill.kind,
      fill.state,
      fill.detail,
    ])
  assert.deepEqual(states(false), [
    [
      'part_image',
      'confirmed_unavailable',
      'Confirmed; this deployment can’t apply it yet: it needs the third effects version.',
    ],
    [
      'parameter',
      'confirmed_unavailable',
      'Confirmed; this deployment can’t apply it yet: it needs the third effects version.',
    ],
  ])
  assert.deepEqual(
    states(true).map(([kind, state]) => [kind, state]),
    [
      ['part_image', 'ready'],
      ['parameter', 'ready'],
    ],
  )
})

test('different confirmed crops for one target require a choice; the same crop is ready', () => {
  const lots = [fillLot, id(115)]
  for (const same of [true, false]) {
    const result = project({
      capture: captureWith(
        capture.parts as unknown as object[],
        lots.map((lot) => agentLot(lot, fillPart, lot)),
      ),
      match: match(
        lots.map((lot) => decided(lot, 'fill_gaps', { pk: '12', name: 'MCU-0012' }, {})),
      ),
      partImages: lots.map((lotId, i) => ({ lotId, versionId: id(782 + (same ? 0 : i)) })),
    })
    const image = byKey(result, `part:${fillPart}`).fills?.find(
      (fill) => fill.kind === 'part_image',
    )
    assert.strictEqual(image?.state, same ? 'ready' : 'needs_confirmation')
    if (!same) assert.match(image!.detail, /different photos/)
  }
})

test('confirming a value over one naming a draft carries the value it replaces', () => {
  const draftMaker = { draft_id: id(950), kind: 'manufacturer' as const }
  const draftLink = { draft_id: id(951), kind: 'category_parameter' as const }
  const drafted = {
    ...diodeSpec,
    parameters: [
      { template: ref(903, 'parameter_template'), category_mapping: draftLink, value: '1 MHz' },
    ],
    manufacturer: { company: draftMaker, mpn: '1N4148W-7-F' },
  }
  const stamp = { version: '9', actor_id: id(2), created_at: '2026-12-11T00:00:00.000Z' }
  const withDrafts = {
    ...captureWith(
      [{ id: diodePart, label: 'Diode', revision: '2', choice: { mode: 'create', spec: drafted } }],
      [agentLot(diodeLots[0], diodePart, 'Diode reel A')],
    ),
    catalogue_drafts: [
      { draft_id: id(950), kind: 'manufacturer', value: { name: 'Diodes' }, ...stamp },
      {
        draft_id: id(951),
        kind: 'category_parameter',
        value: { category: ref(901, 'category'), template: ref(903, 'parameter_template') },
        ...stamp,
      },
    ],
  } as unknown as CaptureSnapshotDto
  const proposed = research(diodeLots[0], {
    manufacturer: {
      company: { choice: 'existing', reference: ref(909, 'company'), sources: [note] },
      mpn: '1N4148WS-7-F',
      sources: [note],
    },
    category: (crystalResearch as { category?: unknown }).category,
    parameters: (crystalResearch as { parameters?: unknown }).parameters,
  })
  const result = project({
    capture: withDrafts,
    processing: processing([job(701, diodeLots[0], 'research', [proposal(720, proposed)])]),
  })
  const values = byKey(result, `part:${diodePart}`).proposed_values ?? []
  const confirm = (field: string) => values.find((value) => value.field === field)?.confirm
  assert.deepEqual(confirm('mpn'), {
    kind: 'record',
    target: { kind: 'manufacturer_part', part_subject_id: diodePart },
    operation: {
      op: 'set_mpn',
      company: ref(909, 'company'),
      mpn: '1N4148WS-7-F',
      base: drafted.manufacturer,
    },
  })
  assert.deepEqual((confirm('parameter') as { operation: object }).operation, {
    op: 'set_parameter',
    template: ref(903, 'parameter_template'),
    category_mapping: ref(905, 'category_parameter'),
    value: '16 MHz',
    base: drafted.parameters[0],
  })
  // Both apply, as the server applies them.
  for (const field of ['mpn', 'parameter']) {
    applyRecordChange(withDrafts, confirm(field) as never)
  }
})

const frequency = (value: string, confidence: string) => ({
  name: 'Frequency',
  value,
  template: ref(903, 'parameter_template'),
  category_mapping: ref(905, 'category_parameter'),
  sources: [note],
  confidence,
})

test('a template Research gives twice is one proposed value, its other reading an alternative', () => {
  const values = {
    category: { choice: 'existing', reference: ref(901, 'category'), sources: [note] },
    parameters: [frequency('16 MHz', 'high'), frequency('8 MHz', 'low')],
  }
  const projected = (spec: InventoryPartSpecDto) => {
    const capture = captureWith(
      [{ id: diodePart, label: 'Diode', revision: '2', choice: { mode: 'create', spec } }],
      [agentLot(diodeLots[0], diodePart, 'Diode reel A')],
    )
    const result = project({
      capture,
      processing: processing([
        job(701, diodeLots[0], 'research', [proposal(720, research(diodeLots[0], values))]),
      ]),
    })
    return { capture, result }
  }

  const { capture, result } = projected(diodeSpec)
  const part = byKey(result, `part:${diodePart}`)
  const proposed = part.proposed_values?.filter((value) => value.field === 'parameter') ?? []
  assert.deepEqual(
    proposed.map((value) => [value.value, value.confidence, value.sources?.conflict]),
    [['16 MHz', 'high', true]],
  )
  assert.deepEqual(
    proposed[0].sources?.others.map((other) => [other.value, other.from[0].confidence]),
    [['8 MHz', 'low']],
  )
  assert.deepEqual(
    applyRecordChange(capture, proposed[0].confirm as never)
      .specs.get(diodePart)
      ?.parameters.map((parameter) => parameter.value),
    ['16 MHz'],
  )

  // Once confirmed, the parameter still offers the other reading.
  const confirmed = projected({
    ...diodeSpec,
    parameters: [
      {
        template: ref(903, 'parameter_template'),
        category_mapping: ref(905, 'category_parameter'),
        value: '16 MHz',
      },
    ],
  }).result
  const origin = byKey(confirmed, `parameter:${diodePart}:201`).fields[0].origin
  assert.strictEqual(origin.kind, 'step')
  assert.deepEqual(origin.kind === 'step' ? origin.alternatives : undefined, [
    { value: '8 MHz', confidence: 'low' },
  ])
  assert.deepEqual(
    byKey(confirmed, `part:${diodePart}`).proposed_values?.filter(
      (value) => value.field === 'parameter',
    ) ?? [],
    [],
  )
})

test('a new category carries what its searches established, and one never recorded says nothing', () => {
  for (const check of ['checked', 'name_exists', 'unchecked', undefined] as const) {
    const proposed = {
      ...proposal(
        720,
        research(diodeLots[0], {
          category: { choice: 'proposed_new', name: 'Zeners', reason: 'None.', sources: [note] },
          parameters: [frequency('16 MHz', 'high')],
        }),
      ),
      ...(check ? { category_check: check } : {}),
    }
    const part = (catalogueCreation: boolean) =>
      byKey(
        project({
          catalogueCreation,
          capture: captureWith(
            [
              {
                id: diodePart,
                label: 'Diode',
                revision: '2',
                choice: { mode: 'create', spec: diodeSpec },
              },
            ],
            [agentLot(diodeLots[0], diodePart, 'Diode reel A')],
          ),
          processing: processing([job(701, diodeLots[0], 'research', [proposed])]),
        }),
        `part:${diodePart}`,
      )
    for (const shown of [part(false).unsupported, part(true).draft_offers]) {
      const [category] = (shown ?? []).filter((item) => item.field === 'category')
      assert.strictEqual(category?.category_check, check)
      assert.isTrue(
        (shown ?? []).every((item) => item.field === 'category' || !('category_check' in item)),
      )
    }
  }
})

test('a repeated template shows a reading its Part can take, and lists each value when there is none', () => {
  const unlinked = { ...frequency('8 MHz', 'low'), category_mapping: null }
  const part = (parameters: object[], spec = diodeSpec, catalogueCreation = false) =>
    project({
      catalogueCreation,
      capture: captureWith(
        [{ id: diodePart, label: 'Diode', revision: '2', choice: { mode: 'create', spec } }],
        [agentLot(diodeLots[0], diodePart, 'Diode reel A')],
      ),
      processing: processing([
        job(701, diodeLots[0], 'research', [
          proposal(
            720,
            research(diodeLots[0], {
              category: { choice: 'existing', reference: ref(901, 'category'), sources: [note] },
              parameters,
            }),
          ),
        ]),
      ]),
    })
  const listed = byKey(part([frequency('16 MHz', 'high'), unlinked]), `part:${diodePart}`)
  assert.deepEqual(
    (listed.unsupported ?? []).filter((item) => item.field === 'parameter'),
    [],
  )

  // With no reading the Part can take, each different value is still listed, or offered.
  const neither = [{ ...unlinked, value: '16 MHz' }, unlinked, unlinked]
  const apart = byKey(part(neither), `part:${diodePart}`)
  assert.deepEqual(
    (apart.unsupported ?? []).map((item) => item.value),
    ['Frequency: 16 MHz', 'Frequency: 8 MHz'],
  )
  const offered = byKey(part(neither, diodeSpec, true), `part:${diodePart}`)
  assert.deepEqual(
    (offered.draft_offers ?? []).map((item) => item.value),
    ['16 MHz', '8 MHz'],
  )

  // A link the Part's category can't use doesn't hide a later reading it can.
  const misfit = {
    ...frequency('16 MHz', 'high'),
    category_mapping: { ...ref(905, 'category_parameter'), pk: '999' },
  }
  const usable = part([misfit, frequency('8 MHz', 'low')])
  const [value] = byKey(usable, `part:${diodePart}`).proposed_values!.filter(
    (item) => item.field === 'parameter',
  )
  assert.deepEqual(
    [value.value, value.sources?.others.map((other) => other.value)],
    ['8 MHz', ['16 MHz']],
  )
  assert.isEmpty(byKey(usable, `part:${diodePart}`).unsupported ?? [])
  const taken = part([misfit, frequency('8 MHz', 'low')], {
    ...diodeSpec,
    parameters: [
      {
        template: ref(903, 'parameter_template'),
        category_mapping: ref(905, 'category_parameter'),
        value: '8 MHz',
      },
    ],
  })
  assert.strictEqual(byKey(taken, `parameter:${diodePart}:201`).fields[0].origin.kind, 'step')

  const readings = ['16 MHz', '16 MHz', '1 MHz', '1 MHz', '2 MHz', '3 MHz', '4 MHz', '5 MHz']
  const confirmed = part(
    readings.map((value) => frequency(value, 'high')),
    {
      ...diodeSpec,
      parameters: [
        {
          template: ref(903, 'parameter_template'),
          category_mapping: ref(905, 'category_parameter'),
          value: '16 MHz',
        },
      ],
    },
  )
  const { origin } = byKey(confirmed, `parameter:${diodePart}:201`).fields[0]
  assert.deepEqual(
    origin.kind === 'step' ? origin.alternatives?.map((other) => other.value) : undefined,
    ['1 MHz', '2 MHz', '3 MHz', '4 MHz'],
  )
})

describe('a template Research gives twice or three times', () => {
  const links = {
    usable: ref(905, 'category_parameter'),
    unusable: { ...ref(905, 'category_parameter'), pk: '999' },
    missing: null,
  }
  const readings = ['16 MHz', '8 MHz'].flatMap((value) =>
    Object.values(links).map((link) => ({ ...frequency(value, 'high'), category_mapping: link })),
  )
  const pairs = readings.flatMap((one) => readings.map((two) => [one, two]))
  const lists = [...pairs, ...pairs.flatMap((pair) => readings.map((next) => [...pair, next]))]
  const valuesOf = (parameters: { value: string }[]) => [
    ...new Set(parameters.map((item) => item.value)),
  ]
  const named = (parameters: typeof readings) =>
    JSON.stringify(parameters.map((item) => [item.value, item.category_mapping?.pk ?? null]))

  const batchOf = (parameters: object[], spec = diodeSpec, catalogueCreation = false) =>
    project({
      catalogueCreation,
      capture: captureWith(
        [{ id: diodePart, label: 'Diode', revision: '2', choice: { mode: 'create', spec } }],
        [agentLot(diodeLots[0], diodePart, 'Diode reel A')],
      ),
      processing: processing([
        job(701, diodeLots[0], 'research', [
          proposal(
            720,
            research(diodeLots[0], {
              category: { choice: 'existing', reference: ref(901, 'category'), sources: [note] },
              parameters,
            }),
          ),
        ]),
      ]),
    })

  test.each([false, true])(
    'shows each different reading exactly once, whichever its Part can take (creation %s)',
    (catalogueCreation) => {
      for (const parameters of lists) {
        const part = byKey(batchOf(parameters, diodeSpec, catalogueCreation), `part:${diodePart}`)
        const proposed = (part.proposed_values ?? []).filter((item) => item.field === 'parameter')
        const shown = [
          ...proposed.flatMap((item) => [
            item.value,
            ...(item.sources?.others.map((other) => other.value) ?? []),
          ]),
          ...(part.unsupported ?? []).map((item) => item.value.replace('Frequency: ', '')),
          ...(part.draft_offers ?? []).map((item) => item.value),
        ]
        assert.sameMembers(shown, valuesOf(parameters), named(parameters))
        const first = parameters.find((item) => item.category_mapping === links.usable)
        assert.strictEqual(proposed[0]?.value, first?.value, named(parameters))
      }
    },
  )

  const holding = (value: string) => ({
    ...diodeSpec,
    parameters: [
      { template: ref(903, 'parameter_template'), category_mapping: links.usable, value },
    ],
  })

  test('gives a parameter the Part holds each other value once, and none when all agree', () => {
    for (const parameters of lists) {
      for (const value of ['16 MHz', '8 MHz', '4 MHz']) {
        const { origin } = byKey(batchOf(parameters, holding(value)), `parameter:${diodePart}:201`)
          .fields[0]
        if (origin.kind === 'step') {
          assert.sameMembers(
            [value, ...(origin.alternatives?.map((other) => other.value) ?? [])],
            valuesOf(parameters),
            named(parameters),
          )
        }
      }
      const shown = parameters.find((item) => item.category_mapping === links.usable)
      if (shown) {
        const held = byKey(batchOf(parameters, holding(shown.value)), `parameter:${diodePart}:201`)
          .fields[0]
        assert.strictEqual(held.origin.kind, 'step', named(parameters))
      }
    }
  })

  test('lists no other value when a reading’s own alternative repeats it', () => {
    const repeated = {
      ...frequency('16 MHz', 'high'),
      alternatives: [{ value: '16 MHz', sources: [note], confidence: 'low' }],
    }
    const { origin } = byKey(batchOf([repeated], holding('16 MHz')), `parameter:${diodePart}:201`)
      .fields[0]
    assert.strictEqual(origin.kind, 'step')
    assert.notProperty(origin, 'alternatives')
  })
})

test('a gap fill shows every reading Research gave its template', () => {
  const fillsFor = (values: object) =>
    byKey(
      project({
        processing: processing([
          job(703, fillLot, 'research', [proposal(750, research(fillLot, values))]),
        ]),
        match: match([
          decided(
            fillLot,
            'fill_gaps',
            { pk: '12', name: 'MCU-0012' },
            {
              part: { pk: '12', name: 'MCU-0012', has_image: true },
              missing: [{ kind: 'parameter', template: '201', name: 'Frequency' }],
            },
          ),
        ]),
      }),
      `part:${fillPart}`,
    ).fills ?? []
  const fills = fillsFor({
    parameters: [frequency('16 MHz', 'high'), frequency('8 MHz', 'medium')],
  })
  assert.strictEqual(fills.length, 1)
  assert.strictEqual(fills[0].proposed?.value, '16 MHz')
  assert.deepEqual(
    fills[0].proposed?.sources?.others.map((other) => other.value),
    ['8 MHz'],
  )

  // The same reading a lot's fields show: the first the category can use.
  const [usable] = fillsFor({
    category: { choice: 'existing', reference: ref(901, 'category'), sources: [note] },
    parameters: [
      {
        ...frequency('16 MHz', 'high'),
        category_mapping: { ...ref(905, 'category_parameter'), pk: '999' },
      },
      frequency('8 MHz', 'medium'),
    ],
  })
  assert.strictEqual(usable.proposed?.value, '8 MHz')
})

test('an existing Part offers Research’s other values as changes only where they can be applied', () => {
  const company = {
    choice: 'existing',
    reference: ref(909, 'company'),
    reason: 'The label names it',
    sources: [note],
  }
  const found = research(fillLot, {
    parameters: [
      {
        name: 'Frequency',
        value: '16 MHz',
        template: ref(903, 'parameter_template'),
        category_mapping: ref(905, 'category_parameter'),
        confidence: 'high',
        sources: [note],
      },
      { name: 'Colour', value: 'Blue', template: null, category_mapping: null, sources: [note] },
    ],
    manufacturer: { company, mpn: 'MCU-1', sources: [note] },
  })
  const target = { pk: '12', name: 'MCU-0012' }
  const lot = (missing: object[] = []) =>
    decided(fillLot, 'fill_gaps', target, {
      part: { ...target, has_image: true },
      missing,
    })
  const input = {
    processing: processing([job(703, fillLot, 'research', [proposal(750, found)])]),
    match: match([lot()]),
  }
  const partOf = (fields: Partial<RecordsInput> = {}) =>
    byKey(project({ ...input, ...fields }), `part:${fillPart}`)

  const offered = partOf({ existingPartChanges: true })
  assert.deepEqual(
    offered.part_changes?.map(({ kind, state, proposed }) => [
      kind,
      state,
      proposed?.value,
      proposed?.company,
    ]),
    [
      ['parameter', 'needs_confirmation', '16 MHz', undefined],
      ['manufacturer_part', 'needs_confirmation', 'MCU-1', 'Diodes Incorporated'],
    ],
  )
  // What it has no template for still can't be applied; nothing else is listed twice.
  const colour = ['parameter', 'Colour: Blue']
  const listed = (part: BatchRecordDto) =>
    part.unsupported?.map(({ field, value }) => [field, value])
  assert.deepEqual(listed(offered), [colour])
  assert.isUndefined(offered.part_changes_unapplied)
  assert.strictEqual(offered.part_changes?.[0]?.proposed?.confidence, 'high')

  const earlier = partOf()
  assert.isUndefined(earlier.part_changes)
  assert.isTrue(earlier.part_changes_unapplied)
  assert.deepEqual(listed(earlier), [
    colour,
    ['manufacturer', 'MCU-1'],
    ['parameter', 'Frequency: 16 MHz'],
  ])
  assert.include(earlier.unsupported?.[2]?.why, 'isn’t set up to write those changes')

  // One Match found missing is a fill, not a change.
  const filled = partOf({
    match: match([lot([{ kind: 'parameter', template: '201', name: 'Frequency' }])]),
    existingPartChanges: true,
  })
  assert.deepEqual(
    filled.part_changes?.map(({ kind }) => kind),
    ['manufacturer_part'],
  )
  assert.deepEqual(
    filled.fills?.map(({ label, proposed }) => [label, proposed?.value]),
    [['Frequency', '16 MHz']],
  )
  assert.deepEqual(listed(filled), [colour])
})

test('a confirmed change says what it replaces, and waits where it can’t be applied', () => {
  const target = { pk: '144', name: 'RES-0144' }
  const own = { lot_id: stockedLot, part_pk: '144' }
  const input = {
    match: match([
      decided(stockedLot, 'add_stock', target, { part: { ...target, has_image: true } }),
    ]),
    changeConfirmations: [
      {
        ...own,
        template_pk: '201',
        value: '1%',
        source: { kind: 'operator' as const },
        expected: { row_pk: '5501', data: '5%' },
      },
    ],
    companyParts: [
      {
        ...own,
        role: 'supplier' as const,
        choice: { company: ref(909, 'company'), number: 'SKU-1' },
      },
      // Chosen for another Part, before the lot's was changed.
      {
        ...own,
        part_pk: '9',
        role: 'manufacturer' as const,
        choice: { company: ref(909, 'company'), number: 'MPN-1' },
      },
    ],
  }
  const changesOf = (existingPartChanges: boolean) =>
    byKey(project({ ...input, existingPartChanges }), `part:${stockedPart}`).part_changes!
  assert.deepEqual(changesOf(true), [
    {
      ...own,
      kind: 'parameter',
      template_pk: '201',
      label: 'Frequency',
      state: 'ready',
      detail: 'One approval changes Frequency from 5% to 1% on RES-0144.',
      confirmed: {
        value: '1%',
        source: { kind: 'operator' },
        expected: { row_pk: '5501', data: '5%' },
      },
    },
    {
      ...own,
      kind: 'supplier_part',
      label: 'Supplier part',
      state: 'ready',
      detail: 'One approval adds the supplier part SKU-1 from Diodes Incorporated to RES-0144.',
      chosen: { company: ref(909, 'company'), number: 'SKU-1' },
    },
  ])
  // A template the batch hasn't read has no name to give.
  const [confirmation] = input.changeConfirmations
  const unread = project({
    ...input,
    changeConfirmations: [{ ...confirmation, template_pk: '299' }],
    existingPartChanges: true,
  })
  assert.strictEqual(byKey(unread, `part:${stockedPart}`).part_changes?.[0]?.label, 'Parameter 299')
  assert.deepEqual(
    changesOf(false).map(({ state }) => state),
    ['confirmed_unavailable', 'confirmed_unavailable'],
  )
})
