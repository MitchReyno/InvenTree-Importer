import {
  EMPTY_CAPTURE,
  examineFacts as checkedFacts,
  examineIdentity as checkedIdentity,
  processingJob,
} from './testing/index.ts'
import { DEFAULT_DECISION_SETTINGS } from './agents.ts'
import { CI_COUNTS, runs } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import { assert, test } from 'vitest'
import {
  projectRecords,
  validate,
  type BatchRecordDto,
  type BatchRecordsDto,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
  type RecordSourcesDto,
} from './index.ts'
import { UNDECIDED } from './records-stock.ts'

const context = '1c6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03'
const id = (n: number) => `1c6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const part = id(10)
const lot = id(110)
const location = {
  observation_id: id(913),
  target_context_id: context,
  model: 'location' as const,
  pk: '43',
}

function capture(extra: object = {}, lotExtra: object = {}): CaptureSnapshotDto {
  return {
    ...EMPTY_CAPTURE,
    id: id(1),
    revision: '9',
    target_context_id: context,
    defaults: { location: { mode: 'set', value: location } },
    parts: [
      {
        id: part,
        label: 'RES-0144',
        revision: '1',
        choice: {
          mode: 'set',
          value: { observation_id: id(912), target_context_id: context, model: 'part', pk: '144' },
        },
      },
    ],
    lots: [
      {
        id: lot,
        label: 'Resistor strip',
        revision: '1',
        contribution_key: id(410),
        part_subject_id: part,
        quantity: { mode: 'set', value: '25' },
        location: { mode: 'inherit' },
        ...lotExtra,
      },
    ],
    notes: [],
    observations: [
      {
        id: id(912),
        model: 'part',
        pk: '144',
        target_context_id: context,
        label: 'RES-0144',
        observed_at: '2026-11-30T00:00:00.000Z',
      },
      {
        id: id(913),
        model: 'location',
        pk: '43',
        target_context_id: context,
        label: 'Bin 43',
        observed_at: '2026-11-30T00:00:00.000Z',
      },
    ],
    ...extra,
  } as unknown as CaptureSnapshotDto
}

const note = { kind: 'note' as const, note_id: id(800), text_sha256: 'a'.repeat(64) }

const noteReference = { kind: 'note' as const, note_id: id(800) }

/** Examine's outputs from the fields it found: the identity's NSN, and the rest as facts. */
interface Found {
  date_code?: string
  packaging?: { kind: string; seal: string }
  condition?: string
  nos_signals?: string[]
  nsn?: string
  quantity?: { value: string; basis: string }
}

const fact = (value: unknown) => ({ value, confidence: 'medium', sources: [noteReference] })

function examineIdentity(found: Found) {
  return {
    schema_version: 'examine-identity/2',
    subject_id: lot,
    summary: 'Examine read the label.',
    sources: [note],
    relies_on: { fields: ['identity'], sources: [note] },
    markings: [{ observation_id: id(500), text: ['RES-0144', '8231'] }],
    candidates: [],
    ...(found.nsn
      ? { nsn: { value: found.nsn, confidence: 'high', sources: [noteReference] } }
      : {}),
  }
}

function examineFacts(found: Found) {
  const { nsn: _nsn, quantity, ...rest } = found
  return {
    schema_version: 'examine-facts/1',
    subject_id: lot,
    summary: 'Examine read the stock details.',
    sources: [note],
    relies_on: { fields: ['quantity'], sources: [note] },
    ...Object.fromEntries(Object.entries(rest).map(([field, value]) => [field, fact(value)])),
    ...(quantity
      ? { quantity: { ...quantity, confidence: 'high', sources: [noteReference] } }
      : {}),
  }
}

/** The facts record as proposal `n` and the identity as `n + 4`, in the given state. */
const examined = (n: number, found: Found, state: 'current' | 'stale' = 'current') => {
  const facts = examineFacts(found)
  const factsGiven = Object.keys(facts).some((key) =>
    ['date_code', 'packaging', 'condition', 'nos_signals', 'quantity'].includes(key),
  )
  return [
    ...(factsGiven ? [proposal(n, facts, state)] : []),
    proposal(n + 4, examineIdentity(found), state),
  ]
}

const research = (values: object) => ({
  schema_version: 'research/1',
  subject_id: lot,
  summary: 'Research found the stock notes.',
  sources: [note],
  relies_on: { fields: ['research'], sources: [note] },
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

function stockRecord(input: { capture: CaptureSnapshotDto; processing?: ProcessingSnapshotDto }) {
  const result: BatchRecordsDto = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: input.capture,
    processing: input.processing,
    lotGroups: null,
    stageEffects: true,
  })
  validate('BatchRecords', result)
  return result.records.find((record) => record.key === `stock_item:${lot}`) as BatchRecordDto
}

/** A confirm's stock member, when it is a lot edit. */
const INHERIT = { mode: 'inherit' } as const

const stockOf = (confirm: BatchRecordDto['confirm_all'] | null) =>
  confirm && 'stock' in confirm ? confirm.stock : undefined

const identity: Found = {
  date_code: '8231',
  packaging: { kind: 'Tube', seal: 'sealed' },
  condition: 'Factory sealed, unused',
  nos_signals: ['Faded 1980s label'],
  nsn: '5961-00-123-4567',
}

test('Examine’s stock details appear as proposed values with their source, and nothing is confirmed', () => {
  const record = stockRecord({
    capture: capture(),
    processing: processing([job(702, 'examine', examined(740, identity))]),
  })
  const proposed = record.proposed_values ?? []
  const byField = (field: string) => proposed.filter((value) => value.field === field)

  assert.deepEqual(
    byField('batch').map((value) => [value.value, value.step, value.proposal_id, value.state]),
    [['8231', 'examine', id(740), 'proposed']],
  )
  assert.deepEqual(
    byField('packaging').map((value) => value.value),
    ['Tube, sealed'],
  )
  const condition = byField('condition')[0]
  // The label is shown; the key is what Confirm sends.
  assert.strictEqual(condition.value, 'Unopened')
  assert.strictEqual(condition.original, 'Factory sealed, unused')
  assert.deepEqual(
    byField('stock_tags').map((value) => [value.value, value.step]),
    [
      ['NOS', 'examine'],
      ['nsn:5961-00-123-4567', 'examine'],
    ],
  )
  // Proposals are not values: the record still holds only the operator's quantity.
  assert.deepEqual(
    record.fields.map((field) => field.name),
    ['quantity'],
  )
})

test('Confirm all sets each proposed detail as the operator’s, and the batch then reads as Examine’s', () => {
  const run = processing([job(702, 'examine', examined(740, identity))])
  const record = stockRecord({ capture: capture(), processing: run })
  assert.deepEqual(record.confirm_all, {
    kind: 'lot',
    id: lot,
    stock: {
      batch: { mode: 'set', value: '8231' },
      packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
      condition: { mode: 'set', value: 'unopened' },
      notes: {
        mode: 'set',
        value: 'Markings\n\nRES-0144\n8231',
      },
      add_tags: ['NOS', 'nsn:5961-00-123-4567'],
      // Each field names the value it was shown against, so one changed since is refused.
      base: {
        batch: INHERIT,
        tags: INHERIT,
        packaging: INHERIT,
        condition: INHERIT,
        notes: INHERIT,
      },
    },
  })

  const confirmed = stockRecord({
    capture: capture({
      stock: {
        defaults: {},
        lots: [
          {
            lot_id: lot,
            batch: { mode: 'set', value: '8231' },
            tags: { mode: 'set', value: ['NOS', 'nsn:5961-00-123-4567'] },
            packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
            condition: { mode: 'set', value: 'unopened' },
          },
        ],
      },
    }),
    processing: run,
  })
  const field = (name: string) => confirmed.fields.find((item) => item.name === name)
  // The date code's level and its one note, counted as one source of that kind.
  const fromNote = {
    count: 1,
    kinds: [{ kind: 'note', count: 1 }],
    entries: [{ kind: 'note', note_id: id(800) }],
    conflict: false,
    conflicting: 0,
    others: [],
  } satisfies RecordSourcesDto
  assert.deepEqual(field('batch'), {
    name: 'batch',
    value: '8231',
    origin: {
      kind: 'step',
      step: 'examine',
      proposal_id: id(740),
      confidence: 'medium',
      sources: fromNote,
    },
  })
  assert.strictEqual(field('tags')?.value, 'NOS, nsn:5961-00-123-4567')
  // Both tags read: their sources together, at the lower of their levels.
  const tagValues = record.proposed_values!.filter((value) => value.field === 'stock_tags')
  const tagsOrigin = field('tags')?.origin as {
    kind: string
    confidence?: string
    sources?: RecordSourcesDto
  }
  assert.strictEqual(tagsOrigin.kind, 'step')
  assert.strictEqual(
    tagsOrigin.confidence,
    ['low', 'medium', 'high'].find((level) =>
      tagValues.some((value) => value.confidence === level),
    ),
  )
  assert.deepEqual(tagsOrigin.sources?.entries, [
    ...new Map(
      tagValues
        .flatMap((value) => value.sources?.entries ?? [])
        .map((entry) => [JSON.stringify(entry), entry]),
    ).values(),
  ])
  assert.ok(tagsOrigin.sources?.count, JSON.stringify(tagsOrigin))
  assert.strictEqual(field('packaging')?.value, 'Tube, sealed')
  assert.deepEqual(field('condition'), {
    name: 'condition',
    value: 'Unopened',
    origin: {
      kind: 'step',
      step: 'examine',
      proposal_id: id(740),
      confidence: 'medium',
      sources: fromNote,
    },
  })
  assert.strictEqual(field('status')?.value, 'Attention needed (50)')
  // Only the notes remain proposed.
  assert.deepEqual(
    confirmed.proposed_values?.map((value) => value.field),
    ['stock_notes'],
  )
})

test('Confirm all leaves out a proposal that differs from a value the operator set', () => {
  const record = stockRecord({
    capture: capture({
      stock: { defaults: {}, lots: [{ lot_id: lot, batch: { mode: 'set', value: '9001' } }] },
    }),
    processing: processing([job(702, 'examine', examined(740, identity))]),
  })
  const batch = record.proposed_values?.find((value) => value.field === 'batch')
  assert.strictEqual(batch?.state, 'suggestion')
  assert.deepEqual(batch?.confirm, {
    kind: 'lot',
    id: lot,
    stock: {
      batch: { mode: 'set', value: '8231' },
      base: { batch: { mode: 'set', value: '9001' } },
    },
  })
  const all = record.confirm_all as { stock: Record<string, unknown> }
  assert.strictEqual(all.stock.batch, undefined)
  assert.ok(all.stock.packaging)
  assert.strictEqual(record.fields.find((field) => field.name === 'batch')?.origin.kind, 'operator')
})

test('context tags and the lot’s notes are proposed, never effective until confirmed', () => {
  const record = stockRecord({
    capture: capture({
      settings_intent: {
        value: {
          supplier: { absent: false, selection: { mode: 'unset' } },
          order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
          shared_tags: { manual: ['surplus'], auto: false },
        },
        default_location_draft: null,
        version: '1',
        actor_id: id(2),
        created_at: '2026-11-30T00:00:00.000Z',
      },
      notes: [
        {
          id: id(801),
          subject_id: lot,
          text: 'Two strips, counted by hand',
          actor_id: id(2),
          created_at: '2026-11-30T00:00:00.000Z',
          producer: 'human',
        },
      ],
    }),
    processing: processing([
      job(703, 'research', [
        proposal(
          750,
          research({ notes: [{ record: 'stock', text: 'Reel labels match the lot' }] }),
        ),
      ]),
    ]),
  })
  const tags = record.proposed_values?.filter((value) => value.field === 'stock_tags') ?? []
  assert.deepEqual(
    tags.map((value) => [value.value, value.step, value.proposal_id]),
    [['surplus', 'context', undefined]],
  )
  const notes = record.proposed_values?.find((value) => value.field === 'stock_notes')
  assert.deepEqual(notes?.steps, ['context', 'research'])
  assert.deepEqual(notes?.confirm, {
    kind: 'lot',
    id: lot,
    stock: {
      notes: {
        mode: 'set',
        value: 'This stock\n\nTwo strips, counted by hand\nReel labels match the lot',
      },
      base: { notes: INHERIT },
    },
  })
  assert.strictEqual(
    record.fields.find((field) => field.name === 'tags'),
    undefined,
  )
})

test('the approximate mark is proposed with Examine’s estimate, and Confirm all keeps both', () => {
  const estimate: Found = { quantity: { value: '40', basis: 'two rows of 20' } }
  const record = stockRecord({
    capture: capture(
      {},
      {
        origin: 'agent',
        quantity: { mode: 'inherit' },
        estimated_quantity: '40',
        quantity_basis: 'two rows of 20',
        evidence_observation_ids: [id(420)],
      },
    ),
    processing: processing([job(702, 'examine', examined(740, estimate))]),
  })
  assert.deepEqual(
    record.proposed_values?.map((value) => value.field),
    ['quantity', 'approximate', 'stock_notes'],
  )
  // Confirming the mark alone also accepts the estimate it describes.
  assert.deepEqual(
    record.proposed_values?.find((value) => value.field === 'approximate')?.confirm,
    {
      kind: 'lot',
      id: lot,
      quantity: { mode: 'set', value: '40' },
      stock: { approximate: { mode: 'set', value: true }, base: { approximate: INHERIT } },
    },
  )
  assert.deepEqual(record.confirm_all, {
    kind: 'lot',
    id: lot,
    quantity: { mode: 'set', value: '40' },
    stock: {
      notes: { mode: 'set', value: 'Markings\n\nRES-0144\n8231' },
      approximate: { mode: 'set', value: true },
      base: { notes: INHERIT, approximate: INHERIT },
    },
  })
})

test('a stale Examine output proposes no stock detail', () => {
  const record = stockRecord({
    capture: capture(),
    processing: processing([job(702, 'examine', examined(740, identity, 'stale'))]),
  })
  assert.strictEqual(record.proposed_values, undefined)
  assert.strictEqual(record.confirm_all, undefined)
})

test('once the lot’s own tags are set, proposed tags are suggestions that Confirm all leaves out', () => {
  // The operator removed NOS, keeping only a tag of their own.
  const record = stockRecord({
    capture: capture({
      stock: { defaults: {}, lots: [{ lot_id: lot, tags: { mode: 'set', value: ['spares'] } }] },
    }),
    processing: processing([job(702, 'examine', examined(740, identity))]),
  })
  const tags = record.proposed_values?.filter((value) => value.field === 'stock_tags') ?? []
  assert.deepEqual(
    tags.map((value) => [value.value, value.state]),
    [
      ['NOS', 'suggestion'],
      ['nsn:5961-00-123-4567', 'suggestion'],
    ],
  )
  // A tag's own Confirm adds it to the tags the lot holds when it applies.
  assert.deepEqual(stockOf(tags[0].confirm ?? null), {
    add_tags: ['NOS'],
    base: { tags: { mode: 'set', value: ['spares'] } },
  })
  assert.strictEqual(stockOf(record.confirm_all ?? null)?.add_tags, undefined)
  assert.strictEqual(stockOf(record.confirm_all ?? null)?.tags, undefined)
})

test('tags past the 32 a lot holds are blocked by name, never dropped from Confirm all', () => {
  const full = Array.from({ length: 32 }, (_, index) => `t${index}`)
  const record = stockRecord({
    capture: capture({
      stock: { defaults: {}, lots: [{ lot_id: lot, tags: { mode: 'set', value: full } }] },
    }),
    processing: processing([job(702, 'examine', examined(740, identity))]),
  })
  const nos = record.proposed_values?.find((value) => value.value === 'NOS')
  assert.strictEqual(nos?.confirm, null)
  assert.match(nos?.blocked ?? '', /at most 32/)

  // Tags past the room are blocked, naming why, and Confirm all takes only those that fit.
  const many = Array.from({ length: 32 }, (_, index) => `c${index}`)
  const crowded = stockRecord({
    capture: capture({
      settings_intent: {
        value: {
          supplier: { absent: false, selection: { mode: 'unset' } },
          order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
          shared_tags: { manual: many, auto: false },
        },
        default_location_draft: null,
        version: '1',
        actor_id: id(2),
        created_at: '2026-11-30T00:00:00.000Z',
      },
    }),
    processing: processing([job(702, 'examine', examined(740, identity))]),
  })
  const added = stockOf(crowded.confirm_all ?? null)?.add_tags ?? []
  assert.deepEqual(added.slice(0, 3), ['NOS', 'nsn:5961-00-123-4567', 'c0'])
  assert.strictEqual(added.length, 32)
  const left = crowded.proposed_values?.filter((value) => value.confirm === null) ?? []
  assert.deepEqual(
    left.map((value) => value.value),
    ['c30', 'c31'],
  )
  assert.match(left[0].blocked ?? '', /fill the 32/)
})

test('a batch or tags inherited from defaults equal to Examine’s are the operator’s, not Examine’s', () => {
  const record = stockRecord({
    capture: capture({
      stock: {
        defaults: {
          batch: { mode: 'set', value: '8231' },
          tags: { mode: 'set', value: ['NOS'] },
        },
        lots: [],
      },
    }),
    processing: processing([job(702, 'examine', examined(740, identity))]),
  })
  for (const name of ['batch', 'tags']) {
    assert.deepEqual(record.fields.find((field) => field.name === name)?.origin, {
      kind: 'operator',
    })
  }
})

test('a condition Examine wrote that reads like a label but names none is not the saved one’s source', () => {
  const record = stockRecord({
    capture: capture({
      stock: {
        defaults: {},
        lots: [{ lot_id: lot, condition: { mode: 'set', value: 'attention' } }],
      },
    }),
    processing: processing([job(702, 'examine', examined(740, { condition: 'Needs attention' }))]),
  })
  const proposed = record.proposed_values?.find((value) => value.field === 'condition')
  assert.strictEqual(proposed?.value, 'Needs attention')
  assert.strictEqual(proposed?.confirm, null)
  assert.deepEqual(
    record.fields.find((field) => field.name === 'condition'),
    { name: 'condition', value: 'Needs attention', origin: { kind: 'operator' } },
  )
})

test('a date code with a control character is refused as such, not as too long', () => {
  const record = stockRecord({
    capture: capture(),
    processing: processing([job(702, 'examine', examined(740, { date_code: '82\t31' }))]),
  })
  const batch = record.proposed_values?.find((value) => value.field === 'batch')
  assert.strictEqual(batch?.confirm, null)
  assert.match(batch?.blocked ?? '', /control character/)
})

test('packaging read over two lines is shown and refused, not dropped', () => {
  const record = stockRecord({
    capture: capture(),
    processing: processing([
      job(702, 'examine', examined(740, { packaging: { kind: 'Cut\ntape', seal: 'sealed' } })),
    ]),
  })
  const packaging = record.proposed_values?.find((value) => value.field === 'packaging')
  assert.strictEqual(packaging?.confirm, null)
  assert.match(packaging?.blocked ?? '', /control character/)
})

test('the batch’s notes join the lot’s in the proposed stock notes', () => {
  const at = '2026-11-30T00:00:00.000Z'
  const record = stockRecord({
    capture: capture({
      notes: [
        {
          id: id(801),
          subject_id: null,
          text: 'From the 1987 estate lot',
          actor_id: id(2),
          created_at: at,
          producer: 'human',
        },
        {
          id: id(802),
          subject_id: lot,
          text: 'Two strips',
          actor_id: id(2),
          created_at: at,
          producer: 'human',
        },
      ],
    }),
  })
  const notes = record.proposed_values?.find((value) => value.field === 'stock_notes')
  assert.deepEqual(stockOf(notes?.confirm ?? null), {
    notes: { mode: 'set', value: 'This stock\n\nTwo strips\nFrom the 1987 estate lot' },
    base: { notes: INHERIT },
  })
})

test('a stock item says its stock details are not applied until the deployment applies them', () => {
  const unapplied = stockRecord({ capture: capture() })
  assert.strictEqual(unapplied.stock_details_unapplied, true)
  const applied = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: capture(),
    processing: undefined,
    lotGroups: null,
    stockDetails: true,
  }).records.find((record) => record.type === 'stock_item')
  assert.strictEqual(applied?.stock_details_unapplied, undefined)
})

test('a detail merged lots disagreed on says it is still to be chosen, not taken from the batch', () => {
  const record = stockRecord({
    capture: capture({
      stock: {
        defaults: { tags: { mode: 'set', value: ['spares'] } },
        lots: [{ lot_id: lot, tags: { mode: 'unknown' }, price: { mode: 'unknown' } }],
      },
    }),
  })
  for (const name of ['tags', 'unit_price']) {
    assert.strictEqual(record.fields.find((field) => field.name === name)?.value, UNDECIDED)
  }
  assert.ok(!record.fields.some((field) => field.value?.includes('spares')))
})

test('a confirmed NOS tag keeps the conflict its signals showed, alone or beside the NSN', () => {
  const [factsProposal, identityProposal] = examined(740, identity)
  const facts = factsProposal.value as { nos_signals: Record<string, unknown> }
  facts.nos_signals = {
    ...facts.nos_signals,
    alternatives: [{ value: ['Reprinted label'], confidence: 'low', sources: [noteReference] }],
  }
  const run = processing([job(702, 'examine', [factsProposal, identityProposal])])
  const proposed = stockRecord({ capture: capture(), processing: run })
  const nos = proposed.proposed_values!.find((value) => value.value === 'NOS')!
  assert.strictEqual(nos.sources?.conflict, true, JSON.stringify(nos))

  const withTags = (tags: string[]) =>
    stockRecord({
      capture: capture({
        stock: { defaults: {}, lots: [{ lot_id: lot, tags: { mode: 'set', value: tags } }] },
      }),
      processing: run,
    }).fields.find((field) => field.name === 'tags')?.origin as {
      confidence?: string
      sources?: RecordSourcesDto
    }
  const alone = withTags(['NOS'])
  assert.strictEqual(alone.confidence, nos.confidence)
  assert.deepEqual(alone.sources, nos.sources)
  const both = withTags(['NOS', 'nsn:5961-00-123-4567'])
  assert.strictEqual(both.sources?.conflict, true)
  assert.deepEqual(both.sources?.others, nos.sources?.others)
})

const DATES = ['8231', '8281']
const PACKS = [
  { kind: 'Tube', seal: 'sealed' },
  { kind: 'Reel', seal: 'opened' },
]
const CONDITIONS = ['Factory sealed, unused', 'Scratched and worn']
const CONDITION_KEYS = ['unopened', 'attention']
const NSN = '5961-00-123-4567'
const level = fc.constantFrom('high', 'medium', 'low')
const pick = (length: number) => fc.integer({ min: 0, max: length - 1 })
const factOf = (length: number) =>
  fc.option(fc.record({ at: pick(length), level, other: fc.option(pick(length)) }))

const stockWorld = fc.record({
  date: factOf(2),
  pack: factOf(2),
  condition: factOf(2),
  nos: fc.option(fc.record({ level, other: fc.boolean() })),
  nsn: fc.option(level),
  lot: fc.record({
    batch: fc.option(pick(2)),
    packaging: fc.option(pick(2)),
    condition: fc.option(pick(2)),
    tags: fc.option(fc.subarray(['NOS', `nsn:${NSN}`, 'Bin 4'], { minLength: 1 })),
  }),
})
type StockWorld = typeof stockWorld extends fc.Arbitrary<infer T> ? T : never

function stockOfWorld(drawn: StockWorld, lotStock: Record<string, unknown>) {
  const fact = <T>(
    drawnFact: { at: number; level: string; other: number | null } | null,
    pool: T[],
  ) =>
    drawnFact && {
      value: pool[drawnFact.at],
      confidence: drawnFact.level,
      sources: [noteReference],
      ...(drawnFact.other !== null
        ? {
            alternatives: [
              { value: pool[drawnFact.other], confidence: 'low', sources: [noteReference] },
            ],
          }
        : {}),
    }
  const facts = {
    schema_version: 'examine-facts/1',
    subject_id: lot,
    summary: 'Examine read the stock details.',
    sources: [note],
    relies_on: { fields: ['quantity'], sources: [note] },
    ...(drawn.date ? { date_code: fact(drawn.date, DATES) } : {}),
    ...(drawn.pack ? { packaging: fact(drawn.pack, PACKS) } : {}),
    ...(drawn.condition ? { condition: fact(drawn.condition, CONDITIONS) } : {}),
    ...(drawn.nos
      ? {
          nos_signals: {
            value: ['Faded 1980s label'],
            confidence: drawn.nos.level,
            sources: [noteReference],
            ...(drawn.nos.other
              ? {
                  alternatives: [
                    { value: ['Reprinted label'], confidence: 'low', sources: [noteReference] },
                  ],
                }
              : {}),
          },
        }
      : {}),
  }
  const identity = {
    ...examineIdentity({}),
    ...(drawn.nsn ? { nsn: { value: NSN, confidence: drawn.nsn, sources: [noteReference] } } : {}),
  }
  const given = Object.keys(facts).length > 5
  return stockRecord({
    capture: capture({ stock: { defaults: {}, lots: [{ lot_id: lot, ...lotStock }] } }),
    processing: processing([
      job(702, 'examine', [...(given ? [proposal(740, facts)] : []), proposal(744, identity)]),
    ]),
  })
}

/** The observation the lot's markings are read in. */
const observed = { evidence_observation_ids: [id(420)] }
/** The lot's observation set, which its facts and its identity rest on. */
const lotObservations = { kind: 'observation_set' as const, lot_id: lot, version: '1' }

/** Examine's output of the lot's markings alone, which needs no observation set. */
const markingsOnly = (text: string) =>
  checkedIdentity({
    subject_id: lot,
    relies_on: { fields: ['markings'], sources: [note] },
    sources: [note],
    markings: [{ observation_id: id(420), text: [text] }],
    candidates: [],
  })

/** Examine's identity of the lot, naming what the item is. */
const namedIdentity = (overrides: Parameters<typeof checkedIdentity>[0]) =>
  checkedIdentity({
    subject_id: lot,
    relies_on: { fields: ['identity', 'markings'], sources: [note, lotObservations] },
    sources: [note],
    markings: [{ observation_id: id(420), text: ['LM358M'] }],
    candidates: [{ mpn: 'LM358', confidence: 'high', sources: [noteReference] }],
    ...overrides,
  })

test('an accepted stock detail keeps its credit once the output it came from is stale', () => {
  const said = { confidence: 'high' as const, sources: [noteReference] }
  const { quantity: _counted, ...facts } = checkedFacts({
    subject_id: lot,
    relies_on: { fields: ['quantity'], sources: [note, lotObservations] },
    sources: [note],
    date_code: { value: '2134', ...said },
    packaging: { value: { kind: 'Reel', seal: 'unknown' }, ...said },
    condition: { value: 'OK', ...said },
    nos_signals: { value: ['Old label'], ...said },
  })
  const identity = namedIdentity({ nsn: { value: NSN, ...said } })
  const origins = (condition: string) => {
    const lotStock = {
      lot_id: lot,
      batch: { mode: 'set', value: '2134' },
      packaging: { mode: 'set', value: { kind: 'Reel' } },
      condition: { mode: 'set', value: condition },
      tags: { mode: 'set', value: ['NOS', `nsn:${NSN}`] },
    }
    const record = stockRecord({
      capture: capture({ stock: { defaults: {}, lots: [lotStock] } }, observed),
      processing: processing([
        job(702, 'examine', [
          proposal(740, { ...facts, date_code: { value: '2240', ...said } }),
          proposal(742, facts, 'stale'),
          proposal(744, identity, 'stale'),
        ]),
      ]),
    })
    return Object.fromEntries(
      ['batch', 'packaging', 'condition', 'tags'].map((name) => {
        const { origin } = record.fields.find((field) => field.name === name)!
        return [name, origin.kind === 'step' ? origin.proposal_id : origin.kind]
      }),
    )
  }

  // The current output's own values are its, and the one only the stale output gave is that one's.
  const own = { batch: id(742), packaging: id(740), tags: id(740) }
  assert.deepEqual(origins('ok'), { ...own, condition: id(740) })
  assert.deepEqual(origins('unopened'), { ...own, condition: 'operator' })
})

test('a later output of markings alone leaves the NSN Examine read', () => {
  const nsn = { value: NSN, confidence: 'high' as const, sources: [noteReference] }
  const { proposed_values: values } = stockRecord({
    capture: capture({}, observed),
    processing: processing([
      job(702, 'examine', [
        proposal(740, markingsOnly('LM358N')),
        proposal(742, namedIdentity({ nsn })),
      ]),
    ]),
  })

  const tags = values?.filter(({ field }) => field === 'stock_tags')
  assert.deepEqual(
    tags?.map(({ value, proposal_id: from }) => [value, from]),
    [[`nsn:${NSN}`, id(742)]],
  )
})

test('markings a later output replaced are not offered again once that output is stale', () => {
  const notes = (state: 'current' | 'stale') =>
    stockRecord({
      capture: capture({}, observed),
      processing: processing([
        job(702, 'examine', [
          proposal(740, markingsOnly('LM358N'), state),
          proposal(742, namedIdentity({})),
        ]),
      ]),
    }).proposed_values?.find(({ field }) => field === 'stock_notes')?.value

  assert.include(notes('current'), 'LM358N')
  assert.isUndefined(notes('stale'))
})

test('a confirmed stock field credits Examine only with the level and summary its proposed value shows', async () => {
  const credited = new Set<string>()
  await check('contracts/confirmed-origins', 'stock', [stockWorld], (drawn) => {
    const own = drawn.lot
    const lotStock: Record<string, unknown> = {
      ...(own.batch !== null ? { batch: { mode: 'set', value: DATES[own.batch] } } : {}),
      ...(own.packaging !== null
        ? { packaging: { mode: 'set', value: PACKS[own.packaging] } }
        : {}),
      ...(own.condition !== null
        ? { condition: { mode: 'set', value: CONDITION_KEYS[own.condition] } }
        : {}),
      ...(own.tags !== null ? { tags: { mode: 'set', value: own.tags } } : {}),
    }
    const held = stockOfWorld(drawn, lotStock)
    for (const [name, member, field] of [
      ['batch', 'batch', 'batch'],
      ['packaging', 'packaging', 'packaging'],
      ['condition', 'condition', 'condition'],
      ['tags', 'tags', 'stock_tags'],
    ] as const) {
      const origin = held.fields.find((item) => item.name === name)?.origin
      if (origin?.kind !== 'step') {
        continue
      }
      const { [member]: _held, ...rest } = lotStock
      const open = stockOfWorld(drawn, rest)
      // The tags field is compared with the proposed tags it holds.
      const shown = (open.proposed_values ?? []).filter(
        (value) =>
          value.field === field && (field !== 'stock_tags' || own.tags?.includes(value.value)),
      )
      assert.ok(shown.length, `${name}: credited with no proposed value`)
      credited.add(name)
      if (shown.length === 1) {
        assert.strictEqual(origin.confidence, shown[0].confidence, `${name}: level`)
        assert.deepEqual(origin.sources, shown[0].sources, `${name}: sources`)
        continue
      }
      // Several tags: the lowest level, and every tag's conflict.
      // TODO(#1100): sources and conflicting values of several tags are not compared.
      const levels = shown.map((value) => value.confidence)
      assert.strictEqual(
        origin.confidence,
        ['low', 'medium', 'high'].find((item) => levels.includes(item as never)),
        `${name}: level`,
      )
      assert.strictEqual(
        origin.sources?.conflict,
        shown.some((value) => value.sources?.conflict),
        `${name}: conflict`,
      )
    }
  })
  // A short run may miss a field by chance; a `ci` run or longer reaches each.
  if (runs('contracts/confirmed-origins') >= CI_COUNTS['contracts/confirmed-origins']) {
    assert.deepEqual([...credited].sort(), ['batch', 'condition', 'packaging', 'tags'])
  }
})
