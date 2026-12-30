import { EMPTY_CAPTURE, processingJob } from './testing/index.ts'
import { DEFAULT_DECISION_SETTINGS } from './agents.ts'
import { CI_COUNTS, runs } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import { assert, test } from 'vitest'
import {
  projectRecords,
  validate,
  type BatchMatchDto,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
  type RecordsInput,
} from './index.ts'

const context = '2b7e1c40-5d2a-4e8b-9c11-7a6b5c4d3e02'
const id = (n: number) => `2b7e1c40-5d2a-4e8b-9c11-${n.toString(16).padStart(12, '0')}`

const part = id(10)
const lot = id(110)

const observation = (n: number, model: string, pk: string, label: string, mapping?: object) => ({
  id: id(n),
  model,
  pk,
  ...(mapping ? { mapping } : {}),
  target_context_id: context,
  label,
  observed_at: '2026-12-01T00:00:00.000Z',
})
const observations = [
  observation(901, 'category', '81', 'Crystals', { kind: 'category' }),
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
  observation(909, 'company', '12', 'National Semiconductor', {
    kind: 'company',
    manufacturer: true,
    supplier: false,
  }),
  observation(913, 'location', '43', 'Bin 43'),
]
const ref = (n: number) => {
  const found = observations.find((item) => item.id === id(n))!
  return { observation_id: found.id, target_context_id: context, model: found.model, pk: found.pk }
}

function capture(lotExtra: object = {}): CaptureSnapshotDto {
  return {
    ...EMPTY_CAPTURE,
    id: id(1),
    revision: '9',
    target_context_id: context,
    defaults: { location: { mode: 'set', value: ref(913) } },
    parts: [{ id: part, label: 'Regulator', revision: '1', choice: { mode: 'unset' } }],
    lots: [
      {
        id: lot,
        label: 'Regulator tube',
        revision: '1',
        contribution_key: id(410),
        part_subject_id: part,
        quantity: { mode: 'inherit' },
        location: { mode: 'inherit' },
        origin: 'agent',
        evidence_observation_ids: [id(420)],
        ...lotExtra,
      },
    ],
    notes: [],
    observations,
  } as unknown as CaptureSnapshotDto
}

/** The lot's photo and the datasheet page Research read. */
const photo = {
  kind: 'media_version',
  evidence_id: id(800),
  version_id: id(801),
  sha256: 'b'.repeat(64),
}
const photoReference = { kind: 'media_version', version_id: id(801) }
const datasheet = {
  kind: 'web_page',
  url: 'https://example.com/lm337.pdf',
  title: 'LM337 datasheet',
}
const observationSet = { kind: 'observation_set', lot_id: lot, version: '1' }
const mediaKinds = new Map([[id(801), 'photo' as const]])

/** Each output is checked against its contract, so no fixture is one the server could not hold. */
function checked<T extends object>(value: T): T {
  validate('StageProposal', value)
  return value
}

const examineIdentity = (values: object) =>
  checked({
    schema_version: 'examine-identity/2',
    subject_id: lot,
    summary: 'Examine read the label.',
    sources: [photo],
    relies_on: { fields: ['identity'], sources: [photo, observationSet] },
    markings: [{ observation_id: id(500), text: ['LM317T'] }],
    candidates: [],
    ...values,
  })

const examineFacts = (values: object) =>
  checked({
    schema_version: 'examine-facts/1',
    subject_id: lot,
    summary: 'Examine read the stock details.',
    sources: [photo],
    relies_on: { fields: ['quantity'], sources: [photo, observationSet] },
    ...values,
  })

const researchIdentity = (values: object) =>
  checked({
    schema_version: 'research-identity/1',
    subject_id: lot,
    summary: 'Research identified the part.',
    sources: [photo, datasheet],
    relies_on: { fields: ['identity'], sources: [photo] },
    resolution: 'resolved',
    ...values,
  })

const research = (values: object) =>
  checked({
    schema_version: 'research/1',
    subject_id: lot,
    summary: 'Research read the datasheet.',
    sources: [photo, datasheet],
    relies_on: { fields: ['research'], sources: [photo] },
    ...values,
  })

const proposal = (n: number, value: object, state: 'current' | 'stale' = 'current') => ({
  id: id(n),
  message_id: id(n + 1),
  value,
  currentness: state === 'current' ? { state } : { state, reason: 'source_superseded' },
})
type Job = ProcessingSnapshotDto['jobs'][number]
const job = (n: number, stage: 'examine' | 'research', proposals: object[]) =>
  processingJob({
    id: id(n),
    attempt_id: id(n + 100),
    // Examine's one job is of the batch, not of a lot.
    subject_id: stage === 'examine' ? null : lot,
    stage,
    state: 'ready',
    can_cancel: false,
    proposals: proposals as Job['proposals'],
  })
const processing = (jobs: object[]) =>
  ({ batch_id: id(1), jobs }) as unknown as ProcessingSnapshotDto

/** Match's lot, first merged from Examine's identity, with the fields merged now. */
const match = (merged: { field: string; value: string; stage: string; proposal_id?: string }[]) => {
  const amendments = [...new Set(merged.flatMap(({ proposal_id: from }) => from ?? []))].filter(
    (from) => from !== id(600),
  )
  return {
    batch_id: id(1),
    capture_revision: '9',
    lots: [
      {
        lot_id: lot,
        identity: {
          kind: 'examine',
          proposal_id: id(600),
          ...(amendments.length ? { amendments } : {}),
        },
        identity_revision: '2',
        state: 'clear',
        generation: '1',
        settled_generation: '1',
        keys: [],
        searchable: true,
        candidates: [],
        waits: [],
        merged,
      },
    ],
    questions: [],
  } as unknown as BatchMatchDto
}

function records(input: Partial<RecordsInput>) {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: capture(),
    processing: undefined,
    lotGroups: null,
    stageEffects: true,
    mediaKinds,
    ...input,
  })
  validate('BatchRecords', result)
  return result.records
}
const byKey = (all: BatchRecordDto[], key: string) =>
  all.find((record) => record.key === key) as BatchRecordDto
const proposedOf = (record: BatchRecordDto, field: string) =>
  record.proposed_values?.find((value) => value.field === field)

const photoEntry = { kind: 'photo' as const, evidence_id: id(800), version_id: id(801) }
const NO_CONFLICT = { conflict: false, conflicting: 0, others: [] }

test('a value with no sources shows its level and counts no source', () => {
  const facts = examineFacts({ condition: { value: 'new, unused', confidence: 'medium' } })
  const stock = byKey(
    records({ processing: processing([job(700, 'examine', [proposal(740, facts)])]) }),
    `stock_item:${lot}`,
  )
  const condition = proposedOf(stock, 'condition')
  assert.strictEqual(condition?.step, 'examine')
  assert.strictEqual(condition?.confidence, 'medium')
  assert.deepEqual(condition?.sources, { count: 0, kinds: [], entries: [], ...NO_CONFLICT })
})

test('each fact keeps the reason Examine gave it, proposed or confirmed on the lot', () => {
  const why = (text: string) => ({ confidence: 'high', sources: [photoReference], why: text })
  const facts = examineFacts({
    date_code: { value: '8231', ...why('Printed under the part number.') },
    packaging: { value: { kind: 'tube', seal: 'sealed' }, ...why('Both ends are plugged.') },
    condition: { value: 'new, unused', ...why('The leads are bright.') },
    nos_signals: { value: ['yellowed tube'], ...why('The tube has aged.') },
  })
  const processed = processing([job(700, 'examine', [proposal(740, facts)])])
  const stock = byKey(records({ processing: processed }), `stock_item:${lot}`)
  const reason = (field: string) => proposedOf(stock, field)?.stated_reason
  assert.strictEqual(reason('batch'), 'Printed under the part number.')
  assert.strictEqual(reason('packaging'), 'Both ends are plugged.')
  assert.strictEqual(reason('condition'), 'The leads are bright.')
  assert.strictEqual(reason('stock_tags'), 'The tube has aged.')

  // Confirmed on the lot, the value is still Examine's, so its reason stays with it.
  const own = byKey(
    records({
      processing: processed,
      capture: {
        ...capture(),
        stock: {
          defaults: {},
          lots: [
            {
              lot_id: lot,
              batch: { mode: 'set', value: '8231' },
              tags: { mode: 'set', value: ['NOS'] },
            },
          ],
        },
      } as unknown as CaptureSnapshotDto,
    }),
    `stock_item:${lot}`,
  )
  const reasons = own.fields
    .filter((field) => ['batch', 'tags'].includes(field.name))
    .map((field) => (field.origin.kind === 'step' ? field.origin.stated_reason : field.origin.kind))
  assert.deepEqual(reasons, ['Printed under the part number.', 'The tube has aged.'])
})

test('a quantity’s reason is Examine’s why, or its basis when it gave none', () => {
  const given = (why: object) => {
    const facts = examineFacts({
      quantity: {
        value: '40',
        basis: 'two rows of 20',
        confidence: 'high',
        sources: [photoReference],
        ...why,
      },
    })
    const stock = byKey(
      records({
        capture: capture({ estimated_quantity: '40', quantity_basis: 'two rows of 20' }),
        processing: processing([job(700, 'examine', [proposal(740, facts)])]),
      }),
      `stock_item:${lot}`,
    )
    const origin = stock.fields.find((field) => field.name === 'quantity')!.origin
    return origin.kind === 'estimate' ? origin.stated_reason : origin.kind
  }
  assert.strictEqual(given({}), 'two rows of 20')
  assert.strictEqual(given({ why: 'Every slot is full.' }), 'Every slot is full.')
})

test('an MPN from an Examine candidate keeps the candidate’s reason', () => {
  const examine = examineIdentity({
    candidates: [
      {
        mpn: 'MC7805CT',
        manufacturer: 'Motorola',
        confidence: 'high',
        reason: 'The M logo sits beside the number.',
        sources: [photoReference],
      },
    ],
  })
  const merged = (field: string, value: string) => ({
    field,
    value,
    stage: 'examine',
    proposal_id: id(600),
  })
  const value = proposedOf(
    byKey(
      records({
        processing: processing([job(700, 'examine', [proposal(600, examine)])]),
        match: match([merged('mpn', 'MC7805CT'), merged('manufacturer', 'Motorola')]),
      }),
      `part:${part}`,
    ),
    'mpn',
  )
  assert.strictEqual(value?.stated_reason, 'The M logo sits beside the number.')
  assert.strictEqual(value?.manufacturer?.stated_reason, 'The M logo sits beside the number.')
})

test('a value whose own sources gave another value declares a conflict', () => {
  const facts = examineFacts({
    date_code: {
      value: '8231',
      confidence: 'medium',
      sources: [photoReference],
      alternatives: [{ value: '8281', confidence: 'low', sources: [photoReference] }],
    },
  })
  const stock = byKey(
    records({ processing: processing([job(700, 'examine', [proposal(740, facts)])]) }),
    `stock_item:${lot}`,
  )
  assert.deepEqual(proposedOf(stock, 'batch')?.sources, {
    count: 1,
    kinds: [{ kind: 'photo', count: 1 }],
    entries: [photoEntry],
    conflict: true,
    conflicting: 2,
    others: [
      {
        value: '8281',
        from: [
          {
            step: 'examine',
            proposal_id: id(740),
            alternative: true,
            confidence: 'low',
            sources: [photoEntry],
          },
        ],
      },
    ],
  })
})

test('two stages that disagree on the manufacturer show both values with their stages', () => {
  const examine = examineIdentity({
    candidates: [{ mpn: 'MC7805CT', confidence: 'high', sources: [photoReference] }],
    maker: {
      name: 'Texas Instruments',
      method: 'logo_match',
      confidence: 'medium',
      sources: [photoReference],
    },
  })
  const amendment = researchIdentity({
    mpn: 'MC7805CT',
    mpn_evidence: { confidence: 'high', sources: [datasheet] },
    manufacturer: 'Motorola',
    manufacturer_evidence: { confidence: 'high', sources: [datasheet] },
  })
  const record = byKey(
    records({
      processing: processing([
        job(700, 'examine', [proposal(600, examine)]),
        job(701, 'research', [proposal(730, amendment)]),
      ]),
      match: match([
        { field: 'mpn', value: 'MC7805CT', stage: 'research', proposal_id: id(730) },
        { field: 'manufacturer', value: 'Motorola', stage: 'research', proposal_id: id(730) },
      ]),
    }),
    `part:${part}`,
  )
  const mpn = proposedOf(record, 'mpn')
  assert.deepEqual(mpn?.manufacturer, {
    value: 'Motorola',
    step: 'research',
    confidence: 'high',
    used: 'provisional',
    reasons: ['unsearched', 'edit_refuses', 'conflict'],
    sources: {
      count: 1,
      kinds: [{ kind: 'web_page', count: 1 }],
      entries: [{ kind: 'web_page', url: datasheet.url, title: datasheet.title }],
      conflict: true,
      conflicting: 2,
      others: [
        {
          value: 'Texas Instruments',
          from: [
            {
              step: 'examine',
              proposal_id: id(600),
              alternative: false,
              confidence: 'medium',
              sources: [photoEntry],
            },
          ],
        },
      ],
    },
  })
  // Both stages gave the same MPN, so it is in no conflict.
  assert.deepEqual(mpn?.sources, {
    count: 1,
    kinds: [{ kind: 'web_page', count: 1 }],
    entries: [{ kind: 'web_page', url: datasheet.url, title: datasheet.title }],
    ...NO_CONFLICT,
  })
})

test('a manufacturer Research corrects under Examine’s MPN is credited to Research', () => {
  const examine = examineIdentity({
    candidates: [{ mpn: 'MC7805CT', confidence: 'high', sources: [photoReference] }],
    maker: {
      name: 'Texas Instruments',
      method: 'logo_match',
      confidence: 'medium',
      sources: [photoReference],
    },
  })
  const amendment = researchIdentity({
    manufacturer: 'Motorola',
    manufacturer_evidence: { confidence: 'high', sources: [datasheet] },
  })
  const record = byKey(
    records({
      processing: processing([
        job(700, 'examine', [proposal(600, examine)]),
        job(701, 'research', [proposal(730, amendment)]),
      ]),
      match: match([
        { field: 'mpn', value: 'MC7805CT', stage: 'examine', proposal_id: id(600) },
        { field: 'manufacturer', value: 'Motorola', stage: 'research', proposal_id: id(730) },
      ]),
    }),
    `part:${part}`,
  )
  const mpn = proposedOf(record, 'mpn')

  assert.equal(mpn?.step, 'examine')
  assert.equal(mpn?.manufacturer?.step, 'research')
  assert.equal(mpn?.manufacturer?.value, 'Motorola')
  assert.deepEqual(
    mpn?.manufacturer?.sources?.others.flatMap((other) => other.from.map((from) => from.step)),
    ['examine'],
  )
})

test('Research’s catalogue MPN replacing Examine’s shows the conflict and Examine’s value', () => {
  const examine = examineIdentity({
    candidates: [{ mpn: 'LM317T', confidence: 'high', sources: [photoReference] }],
  })
  const output = research({
    manufacturer: {
      company: {
        choice: 'existing',
        reference: ref(909),
        sources: [datasheet],
        confidence: 'high',
      },
      mpn: 'LM337T',
      sources: [datasheet],
      confidence: 'high',
    },
  })
  const record = byKey(
    records({
      processing: processing([
        job(700, 'examine', [proposal(600, examine)]),
        job(701, 'research', [proposal(720, output)]),
      ]),
      match: match([{ field: 'mpn', value: 'LM317T', stage: 'examine', proposal_id: id(600) }]),
    }),
    `part:${part}`,
  )
  const mpn = proposedOf(record, 'mpn')
  assert.strictEqual(mpn?.value, 'LM337T')
  assert.strictEqual(mpn?.step, 'research')
  assert.deepEqual(mpn?.sources, {
    count: 1,
    kinds: [{ kind: 'web_page', count: 1 }],
    entries: [{ kind: 'web_page', url: datasheet.url, title: datasheet.title }],
    conflict: true,
    conflicting: 2,
    others: [
      {
        value: 'LM317T',
        from: [
          {
            step: 'examine',
            proposal_id: id(600),
            alternative: false,
            confidence: 'high',
            sources: [photoEntry],
          },
        ],
      },
    ],
  })
})

test('a part number that only extends the earlier one is not a conflict', () => {
  const examine = examineIdentity({
    candidates: [{ mpn: '1N4148W', confidence: 'medium', sources: [photoReference] }],
  })
  const amendment = researchIdentity({
    mpn: '1N4148W-7-F',
    mpn_evidence: { confidence: 'high', sources: [photo, datasheet] },
  })
  const record = byKey(
    records({
      processing: processing([
        job(700, 'examine', [proposal(600, examine)]),
        job(701, 'research', [proposal(730, amendment)]),
      ]),
      match: match([
        { field: 'mpn', value: '1N4148W-7-F', stage: 'research', proposal_id: id(730) },
      ]),
    }),
    `part:${part}`,
  )
  assert.deepEqual(proposedOf(record, 'mpn')?.sources, {
    count: 2,
    kinds: [
      { kind: 'photo', count: 1 },
      { kind: 'web_page', count: 1 },
    ],
    entries: [photoEntry, { kind: 'web_page', url: datasheet.url, title: datasheet.title }],
    ...NO_CONFLICT,
  })
})

test('sources are counted by kind, a reported web page and a photo', () => {
  const output = research({
    category: { choice: 'existing', reference: ref(901), sources: [photo], confidence: 'high' },
    parameters: [
      {
        name: 'Frequency',
        value: '16 MHz',
        template: ref(903),
        category_mapping: ref(905),
        sources: [datasheet, photo],
        confidence: 'high',
      },
    ],
  })
  const record = byKey(
    records({ processing: processing([job(701, 'research', [proposal(720, output)])]) }),
    `part:${part}`,
  )
  const frequency = record.proposed_values?.find((value) => value.label === 'Frequency')
  assert.strictEqual(frequency?.confidence, 'high')
  assert.deepEqual(frequency?.sources, {
    count: 2,
    kinds: [
      { kind: 'photo', count: 1 },
      { kind: 'web_page', count: 1 },
    ],
    entries: [{ kind: 'web_page', url: datasheet.url, title: datasheet.title }, photoEntry],
    ...NO_CONFLICT,
  })
})

test('a value the operator entered shows no level and no sources', () => {
  const facts = examineFacts({
    quantity: {
      value: '40',
      basis: 'Two rows of 20.',
      confidence: 'medium',
      sources: [photoReference],
    },
  })
  const stock = byKey(
    records({
      capture: capture({ quantity: { mode: 'set', value: '38' } }),
      processing: processing([job(700, 'examine', [proposal(740, facts)])]),
    }),
    `stock_item:${lot}`,
  )
  assert.deepEqual(
    stock.fields.find((field) => field.name === 'quantity'),
    {
      name: 'quantity',
      value: '38',
      origin: { kind: 'operator' },
    },
  )
})

test('a quantity Examine could not determine says so, with why', () => {
  const facts = examineFacts({
    quantity: { determined: false, why: 'The tube is opaque.' },
    condition: { value: 'new, unused', confidence: 'medium' },
  })
  const stock = byKey(
    records({ processing: processing([job(700, 'examine', [proposal(740, facts)])]) }),
    `stock_item:${lot}`,
  )
  assert.deepEqual(
    stock.fields.find((field) => field.name === 'quantity'),
    {
      name: 'quantity',
      value: null,
      origin: {
        kind: 'undetermined',
        step: 'examine',
        proposal_id: id(740),
        why: 'The tube is opaque.',
      },
    },
  )
  assert.strictEqual(proposedOf(stock, 'quantity'), undefined)
})

test('a confirmed value shows the level and conflicts its proposed value showed', () => {
  const output = research({
    name: { text: 'Regulator', sources: [datasheet], confidence: 'medium' },
    category: { choice: 'existing', reference: ref(901), sources: [datasheet], confidence: 'high' },
    manufacturer: {
      company: {
        choice: 'existing',
        reference: ref(909),
        sources: [datasheet],
        confidence: 'high',
      },
      mpn: 'LM337T',
      sources: [datasheet],
      confidence: 'high',
      alternatives: [{ value: 'LM337K', confidence: 'low', sources: [photo] }],
    },
    description: {
      text: 'Negative adjustable regulator.',
      sources: [datasheet],
      confidence: 'high',
      alternatives: [
        { value: 'Positive adjustable regulator.', confidence: 'low', sources: [photo] },
      ],
    },
  })
  const spec = {
    name: 'Regulator',
    category: ref(901),
    parameters: [],
    manufacturer: { company: ref(909), mpn: 'LM337T' },
    supplier: null,
    tags: [],
    description: 'Negative adjustable regulator.',
  }
  const confirmed = capture()
  confirmed.parts = [{ ...confirmed.parts[0], choice: { mode: 'create', spec } }] as never
  const examine = examineIdentity({
    candidates: [{ mpn: 'LM317T', confidence: 'high', sources: [photoReference] }],
  })
  const all = records({
    capture: confirmed,
    processing: processing([
      job(700, 'examine', [proposal(600, examine)]),
      job(701, 'research', [proposal(720, output)]),
    ]),
    match: match([{ field: 'mpn', value: 'LM317T', stage: 'examine', proposal_id: id(600) }]),
  })
  const origin = (key: string, name: string) =>
    byKey(all, key).fields.find((field) => field.name === name)?.origin as {
      kind: string
      confidence?: string
      sources?: { conflict: boolean; others: { value: string }[] }
    }
  assert.deepEqual(
    origin(`manufacturer_part:${part}`, 'mpn')?.sources?.others.map((item) => item.value),
    ['LM317T', 'LM337K'],
  )

  // The same values still proposed, on a spec that holds neither yet.
  const open = capture()
  const { manufacturer: _m, description: _d, ...bare } = spec
  // Another category with the same name: the proposed one is not the spec's.
  const twin = { ...ref(901), observation_id: id(914), pk: '82' }
  open.parts = [
    {
      ...open.parts[0],
      choice: { mode: 'create', spec: { ...bare, name: 'Other', category: twin } },
    },
  ] as never
  open.observations = [
    ...open.observations,
    { ...open.observations.find((item) => item.id === id(901))!, id: id(914), pk: '82' },
  ] as never
  const proposed = byKey(
    records({
      capture: open,
      processing: processing([
        job(700, 'examine', [proposal(600, examine)]),
        job(701, 'research', [proposal(720, output)]),
      ]),
      match: match([{ field: 'mpn', value: 'LM317T', stage: 'examine', proposal_id: id(600) }]),
    }),
    `part:${part}`,
  )
  for (const [key, name] of [
    [`part:${part}`, 'name'],
    [`part:${part}`, 'category'],
    [`part:${part}`, 'description'],
    [`manufacturer_part:${part}`, 'mpn'],
  ]) {
    const shown = proposedOf(proposed, name)
    assert.ok(shown, name)
    assert.strictEqual(origin(key, name)?.kind, 'step', name)
    assert.strictEqual(origin(key, name)?.confidence, shown.confidence, name)
    assert.deepEqual(origin(key, name)?.sources, shown.sources, name)
  }
  assert.strictEqual(origin(`part:${part}`, 'description')?.sources?.conflict, true)
  assert.strictEqual(origin(`manufacturer_part:${part}`, 'mpn')?.sources?.conflict, true)
  // The same MPN under another company is the operator's.
  const otherMaker = { ...ref(909), observation_id: id(915), pk: '13' }
  const elsewhere = capture()
  elsewhere.parts = [
    {
      ...elsewhere.parts[0],
      choice: {
        mode: 'create',
        spec: { ...spec, manufacturer: { company: otherMaker, mpn: 'LM337T' } },
      },
    },
  ] as never
  elsewhere.observations = [
    ...elsewhere.observations,
    { ...elsewhere.observations.find((item) => item.id === id(909))!, id: id(915), pk: '13' },
  ] as never
  assert.deepEqual(
    byKey(
      records({
        capture: elsewhere,
        processing: processing([job(701, 'research', [proposal(720, output)])]),
      }),
      `manufacturer_part:${part}`,
    ).fields.find((field) => field.name === 'mpn')?.origin,
    { kind: 'operator' },
  )
  // The category the operator chose is theirs, though it shares the proposed one's name.
  assert.deepEqual(
    byKey(
      records({
        capture: open,
        processing: processing([job(701, 'research', [proposal(720, output)])]),
      }),
      `part:${part}`,
    ).fields.find((field) => field.name === 'category')?.origin,
    { kind: 'operator' },
  )
})

test('an MPN Match merged under a maker it could not resolve is not credited to a stage', () => {
  const examine = examineIdentity({
    candidates: [{ mpn: 'LM317T', confidence: 'high', sources: [photoReference] }],
    maker: {
      name: 'Unknown Maker Co',
      method: 'text',
      confidence: 'medium',
      sources: [photoReference],
    },
  })
  const confirmed = capture()
  confirmed.parts = [
    {
      ...confirmed.parts[0],
      choice: {
        mode: 'create',
        spec: {
          name: 'Regulator',
          category: ref(901),
          parameters: [],
          manufacturer: { company: ref(909), mpn: 'LM317T' },
          supplier: null,
          tags: [],
        },
      },
    },
  ] as never
  const all = records({
    capture: confirmed,
    processing: processing([job(700, 'examine', [proposal(600, examine)])]),
    match: match([
      { field: 'mpn', value: 'LM317T', stage: 'examine', proposal_id: id(600) },
      { field: 'manufacturer', value: 'Unknown Maker Co', stage: 'examine', proposal_id: id(600) },
    ]),
  })
  const fields = byKey(all, `manufacturer_part:${part}`).fields
  assert.deepEqual(
    fields.map((field) => [field.name, field.origin]),
    [
      ['company', { kind: 'operator' }],
      ['mpn', { kind: 'operator' }],
    ],
  )
})

/** Categories and makers the generator chooses from: two categories share a name. */
const categories = [ref(901), { ...ref(901), observation_id: id(914), pk: '82' }]
const otherCategory = { ...ref(901), observation_id: id(916), pk: '83' }
const companies = [ref(909), { ...ref(909), observation_id: id(915), pk: '13' }]
const extraObservations = [
  { ...observations.find((item) => item.id === id(901))!, id: id(914), pk: '82' },
  {
    ...observations.find((item) => item.id === id(901))!,
    id: id(916),
    pk: '83',
    label: 'Oscillators',
  },
  {
    ...observations.find((item) => item.id === id(909))!,
    id: id(915),
    pk: '13',
    label: 'Texas Instruments',
  },
]
const MPNS = ['LM337T', 'LM317T', 'LM337K']
const NAMES = ['Regulator', 'Adjustable regulator']
const TEXTS = ['Negative adjustable regulator.', 'Positive adjustable regulator.']
/** The last is part of the first's name, which Research can refine to the whole. */
const MAKERS = ['National Semiconductor', 'Texas Instruments', 'National Semi']
const level = fc.constantFrom('high', 'medium', 'low')
const index = (length: number) => fc.integer({ min: 0, max: length - 1 })

// TODO(#1100): no parameters are drawn, nor several lots of a Part.
const world = fc.record({
  research: fc.option(
    fc.record({
      name: fc.option(fc.record({ text: index(2), level })),
      category: fc.option(fc.record({ at: index(2), level })),
      description: fc.option(fc.record({ text: index(2), level, other: fc.option(index(2)) })),
      manufacturer: fc.option(
        fc.record({ company: index(2), mpn: index(3), level, other: fc.option(index(3)) }),
      ),
    }),
  ),
  /** What Research gave earlier in its session, in an output it has replaced. */
  replaced: fc.option(fc.record({ company: index(2), mpn: index(3), level })),
  examine: fc.record({
    mpn: fc.option(index(3)),
    maker: fc.option(index(3)),
    level,
    /** Another candidate it named, less sure. */
    other: fc.option(index(3)),
  }),
  /** What Research may add to Examine's identity, or refine in it (`addedTo`). */
  amended: fc.option(fc.record({ mpn: fc.option(index(3)), maker: fc.option(index(2)), level })),
  spec: fc.record({
    name: index(2),
    category: index(2),
    description: fc.option(index(2)),
    manufacturer: fc.option(fc.record({ company: index(2), mpn: index(3) })),
  }),
})
type World = typeof world extends fc.Arbitrary<infer T> ? T : never

/** Examine's other candidate, when it is one. */
const otherOf = ({ examine: { mpn, other } }: World) =>
  mpn === null || other === mpn ? null : other

/** What Research's amendment gives: a value Examine didn't, or the whole of a partial maker. */
function addedTo({ amended, examine }: World) {
  const mpn = examine.mpn === null ? (amended?.mpn ?? null) : null
  const refines = examine.maker === null || (examine.maker === 2 && amended?.maker === 0)
  const maker = refines ? (amended?.maker ?? null) : null
  return mpn === null && maker === null ? null : { mpn, maker, level: amended!.level }
}

function projected(drawn: World, spec: Record<string, unknown>) {
  const r = drawn.research
  const output =
    r &&
    research({
      ...(r.name
        ? { name: { text: NAMES[r.name.text], sources: [datasheet], confidence: r.name.level } }
        : {}),
      ...(r.category
        ? {
            category: {
              choice: 'existing',
              reference: categories[r.category.at],
              sources: [datasheet],
              confidence: r.category.level,
              reason: 'The closest match.',
            },
          }
        : {}),
      ...(r.description
        ? {
            description: {
              text: TEXTS[r.description.text],
              sources: [datasheet],
              confidence: r.description.level,
              ...(r.description.other !== null
                ? {
                    alternatives: [
                      { value: TEXTS[r.description.other], confidence: 'low', sources: [photo] },
                    ],
                  }
                : {}),
            },
          }
        : {}),
      ...(r.manufacturer
        ? {
            manufacturer: {
              company: {
                choice: 'existing',
                reference: companies[r.manufacturer.company],
                sources: [datasheet],
                confidence: r.manufacturer.level,
                reason: 'The logo is theirs.',
              },
              mpn: MPNS[r.manufacturer.mpn],
              sources: [datasheet],
              confidence: r.manufacturer.level,
              ...(r.manufacturer.other !== null
                ? {
                    alternatives: [
                      { value: MPNS[r.manufacturer.other], confidence: 'low', sources: [photo] },
                    ],
                  }
                : {}),
            },
          }
        : {}),
    })
  const earlier =
    drawn.replaced &&
    proposal(
      722,
      research({
        manufacturer: {
          company: {
            choice: 'existing',
            reference: companies[drawn.replaced.company],
            sources: [datasheet],
            confidence: drawn.replaced.level,
          },
          mpn: MPNS[drawn.replaced.mpn],
          sources: [datasheet],
          confidence: drawn.replaced.level,
        },
      }),
      'stale',
    )
  const e = drawn.examine
  const other = otherOf(drawn)
  const identity = examineIdentity({
    candidates:
      e.mpn !== null
        ? [
            { mpn: MPNS[e.mpn], confidence: e.level, sources: [photoReference] },
            ...(other !== null
              ? [{ mpn: MPNS[other], confidence: 'low', sources: [photoReference] }]
              : []),
          ]
        : [],
    ...(e.maker !== null
      ? {
          maker: {
            name: MAKERS[e.maker],
            method: 'text',
            confidence: e.level,
            sources: [photoReference],
          },
        }
      : {}),
  })
  const added = addedTo(drawn)
  const evidence = added && { confidence: added.level, sources: [datasheet] }
  const amendment =
    added &&
    checked({
      schema_version: 'research-identity/1',
      subject_id: lot,
      summary: 'Research read the maker’s datasheet.',
      sources: [datasheet],
      relies_on: { fields: ['identity'], sources: [{ kind: 'proposal', proposal_id: id(600) }] },
      resolution: 'resolved',
      ...(added.mpn !== null ? { mpn: MPNS[added.mpn], mpn_evidence: evidence } : {}),
      ...(added.maker !== null
        ? { manufacturer: MAKERS[added.maker], manufacturer_evidence: evidence }
        : {}),
    })
  const from = (field: string, value: string, amends: boolean) => ({
    field,
    value,
    stage: amends ? 'research' : 'examine',
    proposal_id: amends ? id(724) : id(600),
  })
  const [mpn, maker] = [added?.mpn ?? e.mpn, added?.maker ?? e.maker]
  const merged = [
    ...(mpn !== null ? [from('mpn', MPNS[mpn]!, added?.mpn === mpn)] : []),
    ...(maker !== null ? [from('manufacturer', MAKERS[maker]!, added?.maker === maker)] : []),
  ]
  const researched = [
    ...(output ? [proposal(720, output)] : []),
    ...(amendment ? [proposal(724, amendment)] : []),
    ...(output && earlier ? [earlier] : []),
  ]
  const held = capture()
  held.parts = [{ ...held.parts[0], choice: { mode: 'create', spec } }] as never
  held.observations = [...held.observations, ...extraObservations] as never
  return records({
    capture: held,
    processing: processing([
      job(700, 'examine', [proposal(600, identity)]),
      ...(researched.length ? [job(701, 'research', researched)] : []),
    ]),
    match: match(merged),
  })
}

/** The outputs that give the Part's own MPN, under its maker, or its maker. */
function giving(drawn: World, field: 'mpn' | 'manufacturer') {
  const held = drawn.spec.manufacturer
  const gives = (company: number | null | undefined, mpn: number | null | undefined) =>
    held !== null && company === held.company && (field === 'manufacturer' || mpn === held.mpn)
  const { examine, replaced, research: now } = drawn
  const added = addedTo(drawn)
  // An identity's MPN counts under any maker the lot's identities name.
  const makers = [examine.maker, added?.maker]
  const names = ({ maker, mpn }: { maker: number | null; mpn: number | null }) =>
    (field === 'mpn' ? makers : [maker]).some((company) => gives(company, mpn))
  return {
    current: [
      ...(gives(now?.manufacturer?.company, now?.manufacturer?.mpn) ? [id(720)] : []),
      ...(names(examine) || (field === 'mpn' && names({ maker: null, mpn: otherOf(drawn) }))
        ? [id(600)]
        : []),
      ...(added && names(added) ? [id(724)] : []),
    ],
    stale: now && gives(replaced?.company, replaced?.mpn) ? [id(722)] : [],
  }
}

test('a confirmed field credits a stage only with the level and summary its proposed value shows', async () => {
  const credited = new Set<string>()
  const reasoned = new Set<string>()
  const replacedCredits = new Set<string>()
  await check('contracts/confirmed-origins', 'part', [world], (drawn) => {
    const d = drawn.spec
    const spec: Record<string, unknown> = {
      name: NAMES[d.name],
      category: categories[d.category],
      parameters: [],
      manufacturer: d.manufacturer
        ? { company: companies[d.manufacturer.company], mpn: MPNS[d.manufacturer.mpn] }
        : null,
      supplier: null,
      tags: [],
      ...(d.description !== null ? { description: TEXTS[d.description] } : {}),
    }
    const held = projected(drawn, spec)
    const { description: _d, ...noDescription } = spec
    const fields = [
      ['name', `part:${part}`, 'name', { ...spec, name: 'Sentinel' }],
      ['category', `part:${part}`, 'category', { ...spec, category: otherCategory }],
      ['description', `part:${part}`, 'description', noDescription],
      ['mpn', `manufacturer_part:${part}`, 'mpn', { ...spec, manufacturer: null }],
      ['manufacturer', `manufacturer_part:${part}`, 'company', { ...spec, manufacturer: null }],
    ] as const
    for (const [field, key, name, without] of fields) {
      const record = held.find((item) => item.key === key)
      const origin = record?.fields.find((item) => item.name === name)?.origin
      if (d.manufacturer && (field === 'mpn' || field === 'manufacturer')) {
        // Credited to a current output that gives it, or else to a stale one, or to none.
        const { current, stale } = giving(drawn, field)
        const from = origin?.kind === 'step' ? origin.proposal_id : undefined
        const expected = current.length ? current : stale
        assert.ok(
          from ? expected.includes(from) : !expected.length,
          `${field}: credited to ${from}`,
        )
      }
      // One marked as used is the agent's accepted value filling a blank, not a confirmed one.
      if (origin?.kind !== 'step' || origin.used) {
        continue
      }
      if (origin.proposal_id === id(722)) {
        assert.strictEqual(origin.confidence, drawn.replaced!.level, `${field}: a replaced level`)
        replacedCredits.add(field)
        continue
      }
      if (origin.proposal_id === id(724)) {
        assert.strictEqual(origin.confidence, drawn.amended!.level, `${field}: an amended level`)
        continue
      }
      if (field === 'manufacturer' && origin.step === 'examine' && drawn.examine.mpn === null) {
        // A maker alone is never proposed, so it has only its own level to show.
        assert.strictEqual(origin.confidence, drawn.examine.level, `${field}: a lone maker's level`)
        continue
      }
      const other = otherOf(drawn)
      if (field === 'mpn' && origin.step === 'examine' && d.manufacturer!.mpn === other) {
        // Only the first candidate is proposed, so another has only its own level to show.
        assert.strictEqual(origin.confidence, 'low', `${field}: another candidate's level`)
        continue
      }
      // Research's value is proposed over Examine's, which is credited as it was proposed alone.
      const own =
        origin.proposal_id === id(600) ? { ...drawn, amended: null, research: null } : drawn
      const unconfirmed = projected(own, without)
      const open = byKey(unconfirmed, `part:${part}`)
      // Before it was confirmed the value was proposed, or accepted and so already in its field.
      const filled = unconfirmed
        .find((item) => item.key === key)
        ?.fields.find((item) => item.name === name)?.origin
      const shown =
        (field === 'manufacturer'
          ? proposedOf(open, 'mpn')?.manufacturer
          : proposedOf(open, field)) ??
        (filled?.kind === 'step' && filled.used === 'accepted' ? filled : undefined)
      assert.ok(shown, `${field}: credited to ${origin.step} with no proposed value`)
      credited.add(field)
      assert.strictEqual(origin.confidence, shown.confidence, `${field}: level`)
      assert.deepEqual(origin.sources, shown.sources, `${field}: sources`)
      assert.strictEqual(origin.stated_reason, shown.stated_reason, `${field}: reason`)
      if (origin.stated_reason) {
        reasoned.add(field)
      }
    }
  })
  // Every field was credited in some run, so the check above was reached for each.
  // A short run may miss a field by chance; a `ci` run or longer reaches each.
  if (runs('contracts/confirmed-origins') >= CI_COUNTS['contracts/confirmed-origins']) {
    assert.deepEqual([...credited].sort(), [
      'category',
      'description',
      'manufacturer',
      'mpn',
      'name',
    ])
    assert.deepEqual([...reasoned].sort(), ['category', 'manufacturer'])
    assert.deepEqual([...replacedCredits].sort(), ['manufacturer', 'mpn'])
  }
})
