import { assert, describe, test } from 'vitest'
import {
  acceptedPartSpec,
  lotOutcomes,
  projectRecords,
  validate,
  type AgentDecisionSettingsDto,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type LotPartRounds,
  type ProcessingSnapshotDto,
} from './index.ts'
import {
  HOLDING,
  PROVISIONAL,
  capture,
  examineFacts,
  examineIdentity,
  examineJob,
  id,
  lot,
  match,
  material,
  merged,
  photoRef,
  processing,
  proposal,
  recordEstimate,
  research,
  researchJob,
  datasheet,
  ref,
} from '../tests/support/lot-fields.ts'

/** The lot's Part is an existing one, so only the lot's own values decide its record. */
const onPart = (shape: Parameters<typeof capture>[0] = {}) =>
  capture({ choice: { mode: 'set', value: ref(911) }, ...shape })

function stockRecord(
  facts: object,
  settings: AgentDecisionSettingsDto = PROVISIONAL,
  snapshot: CaptureSnapshotDto = onPart(),
  identity: object = examineIdentity({}),
  matchShape: Parameters<typeof match>[0] = {},
  jobs: object[] = [],
  approved?: boolean,
  claimed: LotPartRounds['claimed_by'] = null,
): BatchRecordDto {
  const read: ProcessingSnapshotDto = processing([
    examineJob(proposal(600, identity), proposal(640, facts)),
    ...jobs,
  ])
  const result = projectRecords({
    capture: recordEstimate(snapshot, read, lot),
    processing: read,
    lotGroups: null,
    match: match(matchShape),
    settings,
    ...(approved === undefined
      ? {}
      : { lotRounds: [{ lot_id: lot, approved, claimed_by: claimed, steps: [] }] }),
  })
  validate('BatchRecords', result)
  const record = result.records.find((item) => item.key === `stock_item:${lot}`)
  assert.ok(record, 'no stock record for the lot')
  return record
}

const fieldOf = (record: BatchRecordDto, name: string) =>
  record.fields.find((item) => item.name === name)
const proposedOf = (record: BatchRecordDto, field: string) =>
  record.proposed_values?.find((item) => item.field === field)

const quantity = (confidence: string, extra: object = {}) => ({
  quantity: {
    value: '50',
    basis: 'Counted from the photo.',
    confidence,
    sources: [photoRef],
    ...extra,
  },
})

describe('a record from a kept output', () => {
  test('names it and the output it was kept from; the lot’s own record does not', () => {
    const description = { text: 'Adjustable regulator', confidence: 'high', sources: [datasheet] }
    const given = proposal(800, output('high', { description }))
    const kept = { kept_from: id(790), kept_under: '4', patched_fields: ['description'] }
    const records = (more: object) => {
      const jobs = [
        examineJob(proposal(600, examineIdentity({}))),
        researchJob({ ...given, ...more }),
      ]
      const read: ProcessingSnapshotDto = processing(jobs)
      const result = projectRecords({
        capture: capture(),
        processing: read,
        lotGroups: null,
        match: match({}),
        settings: PROVISIONAL,
      })
      validate('BatchRecords', result)
      return result.records
    }

    assert.isEmpty(records({}).filter((record) => record.kept_outputs))
    const named = records(kept).filter((record) => record.kept_outputs)
    assert.deepEqual([...new Set(named.map((record) => record.type))], ['part'])
    assert.deepEqual(named[0].kept_outputs, [
      { proposal_id: id(800), step: 'research', lot_id: id(110), job_id: id(701), ...kept },
    ])
  })
})

describe('a /7 lot’s quantity', () => {
  test('an accepted estimate is the quantity, with its level, and needs no Accept', () => {
    const record = stockRecord(examineFacts(quantity('high')))
    assert.deepInclude(fieldOf(record, 'quantity'), { value: '50' })
    assert.deepInclude(fieldOf(record, 'quantity')!.origin, {
      kind: 'estimate',
      used: 'accepted',
      confidence: 'high',
    })
    assert.isNull(record.decision)
    assert.isUndefined(proposedOf(record, 'quantity'))
    assert.isUndefined(record.asked)
  })

  test('a Medium estimate fills it unconfirmed, with its Confirm and why', () => {
    const record = stockRecord(examineFacts(quantity('medium')))
    assert.deepInclude(fieldOf(record, 'quantity')!.origin, {
      used: 'provisional',
      reasons: ['medium'],
    })
    assert.strictEqual(record.decision?.code, 'value_unconfirmed')
    assert.strictEqual(
      record.decision?.detail,
      'Confirm or replace the lot’s unconfirmed quantity before approving it.',
    )
    assert.deepInclude(proposedOf(record, 'quantity'), { used: 'provisional' })
    assert.isNotNull(proposedOf(record, 'quantity')!.confirm)
  })

  test('a Low estimate is unconfirmed and asked by default, and held and asked under hold', () => {
    const low = examineFacts(quantity('low', { question: material }))
    const provisional = stockRecord(low)
    assert.strictEqual(provisional.decision?.code, 'value_unconfirmed')
    assert.deepEqual(provisional.asked, [{ field: 'quantity', line: 'question' }])

    const held = stockRecord(low, HOLDING)
    assert.isNull(fieldOf(held, 'quantity')!.value)
    assert.strictEqual(held.decision?.code, 'field_unanswered')
    assert.strictEqual(
      held.decision?.detail,
      'Answer the question about this lot’s quantity before approving it.',
    )
    assert.deepEqual(held.asked, [{ field: 'quantity', line: 'holds_approval' }])
    assert.deepInclude(proposedOf(held, 'quantity'), { used: 'held' })
  })

  test('an approved lot asks for nothing, held or not, and asks again once no round has it', () => {
    const low = examineFacts(quantity('low', { question: material }))
    const read = (settings: AgentDecisionSettingsDto, approved: boolean) =>
      stockRecord(low, settings, onPart(), examineIdentity({}), {}, [], approved)
    for (const settings of [PROVISIONAL, HOLDING]) {
      const approved = read(settings, true)
      assert.isUndefined(approved.asked)
      assert.isNull(approved.decision)
      assert.strictEqual(approved.state, 'new')

      const released = read(settings, false)
      assert.isDefined(released.asked)
      assert.isNotNull(released.decision)
    }
  })

  test('a lot its round added shows Exists, though a field was left undecided', () => {
    const low = examineFacts(quantity('low', { question: material }))
    const made = { round_number: '1', run_id: id(980), outcome: 'made', live: true } as const
    const added = stockRecord(low, HOLDING, onPart(), examineIdentity({}), {}, [], true, made)
    assert.strictEqual(added.state, 'exists')
    assert.isNull(added.decision)
    assert.isUndefined(added.asked)
  })

  test('an undetermined quantity is held when it matters and blank when it doesn’t', () => {
    const undetermined = examineFacts({
      quantity: { determined: false, why: 'The bag is opaque.', question: material },
    })
    const matters = stockRecord(undetermined)
    assert.strictEqual(matters.decision?.code, 'field_unanswered')
    assert.deepEqual(matters.asked, [{ field: 'quantity', line: 'holds_approval' }])

    const optional = stockRecord(undetermined, { ...PROVISIONAL, important_fields: [] })
    assert.strictEqual(optional.decision?.code, 'quantity_required')
    assert.deepEqual(optional.asked, [{ field: 'quantity', line: 'question' }])
  })

  test('the operator’s quantity is used whatever Examine read, and nothing is asked', () => {
    const own = onPart({ lot: { quantity: { mode: 'set', value: '40' }, operator_edited: true } })
    const record = stockRecord(examineFacts(quantity('low', { question: material })), HOLDING, own)
    assert.deepEqual(fieldOf(record, 'quantity'), {
      name: 'quantity',
      value: '40',
      origin: { kind: 'operator' },
    })
    assert.isNull(record.decision)
    assert.isUndefined(record.asked)
  })
})

describe('a /7 lot’s stock facts', () => {
  const packaging = (confidence: string) => ({
    packaging: { value: { kind: 'tube', seal: 'opened' }, confidence, sources: [photoRef] },
  })

  test('accepted packaging fills its field with its level and is no longer proposed', () => {
    const record = stockRecord(examineFacts({ ...quantity('high'), ...packaging('high') }))
    const filled = fieldOf(record, 'packaging')
    assert.ok(filled, 'packaging is not filled')
    assert.deepInclude(filled.origin, { kind: 'step', step: 'examine', used: 'accepted' })
    assert.strictEqual((filled.origin as { confidence?: string }).confidence, 'high')
    assert.isUndefined(proposedOf(record, 'packaging'))
    assert.isNull(record.decision)
  })

  test('a Medium condition fills it unconfirmed with its status, and blocks until confirmed', () => {
    const record = stockRecord(
      examineFacts({
        ...quantity('high'),
        condition: { value: 'damaged', confidence: 'medium', sources: [photoRef] },
      }),
    )
    assert.deepInclude(fieldOf(record, 'condition')!.origin, { used: 'provisional' })
    assert.ok(fieldOf(record, 'status'), 'the condition’s status is not shown')
    assert.strictEqual(record.decision?.code, 'value_unconfirmed')
    assert.deepInclude(proposedOf(record, 'condition'), { used: 'provisional' })
  })

  test('two unconfirmed values are listed together', () => {
    const record = stockRecord(examineFacts({ ...quantity('medium'), ...packaging('medium') }))
    assert.strictEqual(
      record.decision?.detail,
      'Confirm or replace the lot’s 2 unconfirmed values (quantity and packaging) before approving them.',
    )
  })

  test('a batch default packaging is the operator’s, so the lot’s is neither asked nor blocking', () => {
    const inherited = onPart({
      stock: {
        defaults: { packaging: { mode: 'set', value: { kind: 'reel' } } },
        lots: [],
      },
    })
    const record = stockRecord(
      examineFacts({ ...quantity('high'), ...packaging('low') }),
      HOLDING,
      inherited,
    )
    assert.isNull(record.decision)
    assert.isUndefined(record.asked)
    assert.notDeepInclude(fieldOf(record, 'packaging')?.origin ?? {}, { used: 'accepted' })
  })
})

test('a fact that fills its field shows the reason Examine gave', () => {
  const facts = examineFacts({
    ...quantity('high', { why: 'Every slot is full.' }),
    condition: {
      value: 'new, unused',
      confidence: 'high',
      sources: [photoRef],
      why: 'The leads are bright.',
    },
  })
  const record = stockRecord(facts)
  assert.deepInclude(fieldOf(record, 'condition')!.origin, {
    used: 'accepted',
    stated_reason: 'The leads are bright.',
  })
  assert.deepInclude(fieldOf(record, 'quantity')!.origin, {
    used: 'accepted',
    stated_reason: 'Every slot is full.',
  })
})

describe('a /7 lot’s identity', () => {
  test('before Match settles, an undetermined identity holds Research and Images and approval', () => {
    const record = stockRecord(
      examineFacts(quantity('high')),
      PROVISIONAL,
      onPart(),
      examineIdentity({
        undetermined: {
          mpn: { why: 'The label is worn.' },
          manufacturer: { why: 'No logo.' },
        },
        questions: { mpn: material, manufacturer: material },
      }),
      { state: 'searching', settled: false },
    )
    assert.strictEqual(record.decision?.code, 'field_unanswered')
    assert.sameDeepMembers(record.asked ?? [], [
      { field: 'mpn', line: 'holds_stages' },
      { field: 'manufacturer', line: 'holds_stages' },
    ])
  })

  test('once Match settles, a maker read without its MPN says it is not imported without one', () => {
    const maker = { name: 'Lite-On', method: 'text', confidence: 'high', sources: [photoRef] }
    const record = stockRecord(
      examineFacts(quantity('high')),
      HOLDING,
      onPart(),
      examineIdentity({
        candidates: [],
        maker,
        undetermined: { mpn: { why: 'The label is worn.' } },
        questions: { mpn: material },
      }),
      { merged: merged(null, 'Lite-On') },
    )
    assert.strictEqual(record.identity?.manufacturer?.used, 'shown')
    assert.strictEqual(record.identity?.manufacturer?.waits_on, 'mpn')
  })

  test('a maker read without its MPN is on the lot’s record with how it is used', () => {
    const maker = { name: 'Lite-On', method: 'text', confidence: 'low', sources: [photoRef] }
    const record = stockRecord(
      examineFacts(quantity('high')),
      HOLDING,
      onPart(),
      examineIdentity({
        candidates: [],
        maker,
        undetermined: { mpn: { why: 'The label is worn.' } },
        questions: { mpn: material, manufacturer: material },
      }),
      { state: 'searching', settled: false },
    )
    const { manufacturer, mpn } = record.identity ?? {}
    assert.isUndefined(mpn)
    assert.strictEqual(manufacturer?.value, 'Lite-On')
    assert.strictEqual(manufacturer?.used, 'held')
    assert.strictEqual(manufacturer?.confidence, 'low')
    assert.strictEqual(manufacturer?.sources?.count, 1)
  })
})

test('a lot’s identity keeps the reason its Examine candidate gave, before and after Match', () => {
  const identity = examineIdentity({
    candidates: [
      {
        mpn: 'LTST-C191KRKT',
        manufacturer: 'Lite-On',
        confidence: 'high',
        reason: 'The reel label names both.',
        sources: [photoRef],
      },
    ],
  })
  for (const outcome of [
    { state: 'searching', settled: false },
    { merged: merged('LTST-C191KRKT', 'Lite-On') },
  ]) {
    const record = stockRecord(examineFacts(quantity('high')), HOLDING, onPart(), identity, outcome)
    assert.strictEqual(record.identity?.mpn?.stated_reason, 'The reel label names both.')
    assert.strictEqual(record.identity?.manufacturer?.stated_reason, 'The reel label names both.')
  }
})

describe('a /7 lot’s other values', () => {
  test('a Medium Research parameter is unconfirmed but never blocks: only fields that ask do', () => {
    const spec = {
      name: 'Regulator',
      category: ref(901),
      parameters: [],
      manufacturer: null,
      supplier: null,
      tags: [],
    }
    const output = research({
      category: {
        choice: 'existing',
        reference: ref(901),
        sources: [datasheet],
        confidence: 'high',
      },
      parameters: [
        {
          name: 'Output voltage',
          value: '-1.2 V',
          template: ref(903),
          category_mapping: ref(905),
          sources: [datasheet],
          confidence: 'medium',
        },
      ],
    })
    const record = stockRecord(
      examineFacts(quantity('high')),
      HOLDING,
      capture({ choice: { mode: 'create', spec } }),
      examineIdentity({}),
      {},
      [researchJob(proposal(720, output))],
    )
    assert.isNull(record.decision)
    assert.isUndefined(record.asked)
  })
})

const spec = {
  name: 'Regulator',
  category: ref(901),
  parameters: [],
  manufacturer: null,
  supplier: null,
  tags: [],
}
const output = (confidence: string, extra: object = {}) =>
  research({
    category: {
      choice: 'existing',
      reference: ref(901),
      sources: [datasheet],
      confidence: 'high',
    },
    parameters: [
      {
        name: 'Output voltage',
        value: '-1.2 V',
        template: ref(903),
        category_mapping: ref(905),
        sources: [datasheet],
        confidence,
      },
    ],
    ...extra,
  })

function partRecords(
  snapshot: CaptureSnapshotDto,
  jobs: object[],
  settings: AgentDecisionSettingsDto = PROVISIONAL,
  identity: object = examineIdentity({}),
  matchShape: Parameters<typeof match>[0] = {},
) {
  const read = processing([
    examineJob(proposal(600, identity), proposal(640, examineFacts(quantity('high')))),
    ...jobs,
  ])
  const result = projectRecords({
    capture: recordEstimate(snapshot, read, lot),
    processing: read,
    lotGroups: null,
    match: match(matchShape),
    settings,
  })
  validate('BatchRecords', result)
  return result.records
}

describe('a source kind', () => {
  const KINDS = [
    'label',
    'packing_slip',
    'handwriting',
    'distributor_page',
    'manufacturer_page',
    'datasheet',
  ] as const

  /** What the operator is left to do for a parameter given as `confidence`, whatever its kind. */
  const used = (confidence: string, said: object) => {
    const given = output(confidence)
    const [parameter] = (given as unknown as { parameters: object[] }).parameters
    const records = partRecords(capture({ choice: { mode: 'create', spec } }), [
      researchJob(proposal(720, output(confidence, { parameters: [{ ...parameter, ...said }] }))),
    ])
    const filled = records.find((item) => item.type === 'parameter')?.fields[0].origin
    const proposed = proposedOf(
      records.find((item) => item.key === `part:${id(10)}`)!,
      'parameter',
    )
    const from = filled ?? proposed
    return {
      filled: filled !== undefined,
      used: from && 'used' in from ? from.used : undefined,
      reasons: from && 'reasons' in from ? from.reasons : undefined,
      kind: from && 'source_kind' in from ? from.source_kind : undefined,
    }
  }

  test('is only said of the value: none changes how the app uses it', () => {
    for (const confidence of ['high', 'medium', 'low']) {
      const { kind: _none, ...bare } = used(confidence, {})
      for (const kind of KINDS) {
        assert.deepEqual(used(confidence, { source_kind: kind }), { ...bare, kind })
      }
    }
    assert.strictEqual(used('high', {}).used, 'accepted')
    assert.strictEqual(used('medium', { source_kind: 'manufacturer_page' }).used, 'provisional')
  })
})

describe('a /7 Part’s values', () => {
  test('a High Research parameter fills a created Part’s spec and is no longer proposed', () => {
    const records = partRecords(capture({ choice: { mode: 'create', spec } }), [
      researchJob(proposal(720, output('high'))),
    ])
    const parameter = records.find((item) => item.type === 'parameter')
    assert.ok(parameter, 'the accepted parameter has no record')
    assert.deepInclude(parameter.fields[0].origin, { kind: 'step', used: 'accepted' })
    // The template it needs is listed too, as used by the Part.
    const template = records.find((item) => item.type === 'parameter_template')
    assert.deepEqual(template?.part_ids, [id(10)])
    // No captured spec uses it, so a bulk edit of it would have nothing to rewrite.
    assert.isNull(template!.target)
    const part = records.find((item) => item.key === `part:${id(10)}`)!
    assert.isUndefined(part.proposed_values?.find((value) => value.field === 'parameter'))
  })

  test('a Research description fills a started Part that has none, and a Medium one stays proposed too', () => {
    const described = (confidence: string, own: object = {}) =>
      partRecords(capture({ choice: { mode: 'create', spec: { ...spec, ...own } } }), [
        researchJob(
          proposal(
            720,
            output('high', {
              description: { text: 'Adjustable regulator', sources: [datasheet], confidence },
            }),
          ),
        ),
      ]).find((item) => item.key === `part:${id(10)}`)!
    const accepted = described('high')
    const filled = fieldOf(accepted, 'description')!
    assert.strictEqual(filled.value, 'Adjustable regulator')
    assert.deepInclude(filled.origin, { kind: 'step', used: 'accepted' })
    assert.isUndefined(proposedOf(accepted, 'description'))

    const medium = described('medium')
    const shown = fieldOf(medium, 'description')!
    assert.strictEqual(shown.value, 'Adjustable regulator')
    assert.deepInclude(shown.origin, { used: 'provisional', reasons: ['medium'] })
    assert.deepInclude(proposedOf(medium, 'description'), { used: 'provisional' })
    // The operator's own description is theirs, whatever Research gives.
    const own = described('high', { description: 'Mine' })
    assert.strictEqual(fieldOf(own, 'description')!.value, 'Mine')
  })

  test('a searched Research MPN and manufacturer fill a started Part that has none, unconfirmed unless both are accepted', () => {
    const chosen = (maker: string) =>
      partRecords(
        capture({ choice: { mode: 'create', spec } }),
        [
          researchJob(
            proposal(
              720,
              output('high', {
                manufacturer: {
                  mpn: 'LM337T',
                  company: {
                    choice: 'existing',
                    reference: ref(909),
                    sources: [datasheet],
                    confidence: maker,
                  },
                  sources: [datasheet],
                  confidence: 'high',
                },
              }),
            ),
          ),
        ],
        PROVISIONAL,
        examineIdentity({}),
        { keys: [{ kind: 'mpn', mpn: 'LM337T', manufacturer: 'National Semiconductor' }] },
      )
    const both = chosen('high')
    const record = both.find((item) => item.type === 'manufacturer_part')
    assert.ok(record, 'the accepted MPN has no record')
    assert.strictEqual(fieldOf(record, 'mpn')!.value, 'LM337T')
    const company = both.find((item) => item.type === 'company')
    assert.deepEqual(company?.part_ids, [id(10)])
    assert.isNull(company!.target)
    assert.deepInclude(fieldOf(record, 'mpn')!.origin, { used: 'accepted' })
    assert.isUndefined(
      proposedOf(
        both.find((item) => item.key === `part:${id(10)}`)!,
        'mpn',
      ),
    )
    // One edit writes both, so an unconfirmed manufacturer leaves the MPN unconfirmed too.
    const unconfirmed = chosen('medium')
    const shown = unconfirmed.find((item) => item.type === 'manufacturer_part')
    assert.ok(shown, 'the provisional MPN has no record')
    for (const name of ['mpn', 'company']) {
      assert.deepInclude(fieldOf(shown, name)!.origin, { used: 'provisional' })
    }
    // Nothing is planned with that company yet, so it isn't one the batch uses.
    assert.isUndefined(unconfirmed.find((item) => item.type === 'company'))
  })

  test('an accepted identity from Match fills a started Part as the agent’s, not the operator’s', () => {
    const identity = examineIdentity({
      candidates: [
        {
          mpn: 'LM317T',
          manufacturer: 'National Semiconductor',
          confidence: 'high',
          sources: [photoRef],
        },
      ],
    })
    const records = partRecords(
      capture({ choice: { mode: 'create', spec } }),
      [],
      PROVISIONAL,
      identity,
      {
        merged: merged('LM317T', 'National Semiconductor'),
        keys: [{ kind: 'mpn', mpn: 'LM317T', manufacturer: 'National Semiconductor' }],
      },
    )
    const record = records.find((item) => item.type === 'manufacturer_part')
    assert.ok(record, 'the accepted MPN has no record')
    for (const name of ['mpn', 'company']) {
      assert.deepInclude(fieldOf(record, name)!.origin, { kind: 'step', used: 'accepted' })
    }
  })

  test('the spec a Part is planned with names the output behind each value it adds', () => {
    const processingRead = processing([
      examineJob(
        proposal(
          600,
          examineIdentity({
            candidates: [
              {
                mpn: 'LM317T',
                manufacturer: 'National Semiconductor',
                confidence: 'high',
                sources: [photoRef],
              },
            ],
          }),
        ),
      ),
      researchJob(
        proposal(
          720,
          output('high', {
            description: { text: 'Regulator', sources: [datasheet], confidence: 'medium' },
          }),
        ),
      ),
    ])
    const input = {
      capture: capture({ choice: { mode: 'create', spec } }),
      processing: processingRead,
      match: match({
        merged: merged('LM317T', 'National Semiconductor'),
        keys: [{ kind: 'mpn', mpn: 'LM317T', manufacturer: 'National Semiconductor' }],
      }),
    }
    const filled = acceptedPartSpec(input, lot, lotOutcomes(input, lot, PROVISIONAL))!
    assert.sameDeepMembers(filled.sources, [
      { field: `parameter:template:${ref(903).pk}`, step: 'research', proposal_id: id(720) },
      { field: 'mpn', step: 'examine', proposal_id: id(600) },
      { field: 'manufacturer', step: 'examine', proposal_id: id(600) },
    ])
    // The doubtful description is neither added nor named.
    assert.notProperty(filled.spec, 'description')
  })

  test('parameters published in another order give the same planned spec', () => {
    const snapshot = capture({ choice: { mode: 'create', spec } })
    const [template, mapping] = [903, 905].map((n) =>
      snapshot.observations.find((item) => item.id === id(n))!,
    )
    // A second template of the category, with its mapping.
    const second = [
      { ...template, id: id(904), pk: '202', label: 'Output current' },
      {
        ...mapping,
        id: id(906),
        pk: '302',
        mapping: { kind: 'category_parameter', category_id: '81', template_id: '202' },
      },
    ] as CaptureSnapshotDto['observations']
    snapshot.observations = [...snapshot.observations, ...second]

    const parameter = (of: object, link: object, name: string, value: string) => ({
      name,
      value,
      template: of,
      category_mapping: link,
      sources: [datasheet],
      confidence: 'high',
    })

    const given = [
      parameter(ref(903), ref(905), 'Output voltage', '-1.2 V'),
      parameter(
        { ...ref(903), observation_id: id(904), pk: '202' },
        { ...ref(905), observation_id: id(906), pk: '302' },
        'Output current',
        '1.5 A',
      ),
    ]
    const read = (reversed: boolean) => {
      const input = {
        capture: snapshot,
        processing: processing([
          examineJob(proposal(600, examineIdentity({}))),
          researchJob(
            proposal(720, output('high', { parameters: reversed ? [...given].reverse() : given })),
          ),
        ]),
        match: match({}),
      }
      return acceptedPartSpec(input, lot, lotOutcomes(input, lot, PROVISIONAL))!.spec
    }

    assert.lengthOf(read(false).parameters, 2)
    assert.deepEqual(read(true), read(false))
  })

  test('Confirm all writes what is left to confirm, not a value already filling its field', () => {
    const part = (confidence: string) =>
      partRecords(capture({ choice: { mode: 'create', spec } }), [
        researchJob(
          proposal(
            720,
            output(confidence, {
              description: {
                text: 'Adjustable regulator',
                sources: [datasheet],
                confidence: 'high',
              },
            }),
          ),
        ),
      ]).find((item) => item.key === `part:${id(10)}`)!
    const change = part('medium').confirm_all as unknown as {
      choice: { spec: { description?: string; parameters: object[] } }
    }
    assert.strictEqual(change.choice.spec.parameters.length, 1)
    assert.notProperty(change.choice.spec, 'description')
    // With both accepted there is nothing left to confirm.
    assert.isUndefined(part('high').confirm_all)
  })

  test('Confirm all leaves out an MPN whose manufacturer is held, on a started Part and a new one', () => {
    const identity = examineIdentity({
      candidates: [{ mpn: 'LM317T', confidence: 'high', sources: [photoRef] }],
      maker: {
        name: 'National Semiconductor',
        method: 'text',
        confidence: 'low',
        sources: [photoRef],
      },
      questions: { manufacturer: material },
    })
    const shape = {
      merged: merged('LM317T', 'National Semiconductor'),
      keys: [{ kind: 'mpn', mpn: 'LM317T', manufacturer: 'National Semiconductor' }],
    }
    const jobs = [researchJob(proposal(720, output('medium')))]
    const started = partRecords(
      capture({ choice: { mode: 'create', spec } }),
      jobs,
      HOLDING,
      identity,
      shape,
    ).find((item) => item.key === `part:${id(10)}`)!
    const unstarted = partRecords(
      capture({ lot: { part_subject_id: null } }),
      jobs,
      HOLDING,
      identity,
      shape,
    ).find((item) => item.key === `part:proposed:${lot}`)!
    for (const record of [started, unstarted]) {
      assert.deepInclude(proposedOf(record, 'mpn'), { used: 'held' })
      const change = record.confirm_all as unknown as {
        spec?: { manufacturer: unknown }
        choice?: { spec: { manufacturer: unknown } }
      }
      const written = change.spec ?? change.choice?.spec
      assert.ok(written, 'Confirm all writes no spec')
      assert.isNull(written.manufacturer)
    }
  })

  test('a Medium Research parameter shows unconfirmed in its own field, and stays proposed', () => {
    const records = partRecords(capture({ choice: { mode: 'create', spec } }), [
      researchJob(proposal(720, output('medium'))),
    ])
    const parameter = records.find((item) => item.type === 'parameter')
    assert.ok(parameter, 'the provisional parameter has no record')
    assert.deepInclude(parameter.fields[0].origin, { used: 'provisional', reasons: ['medium'] })
    assert.isUndefined(records.find((item) => item.type === 'parameter_template'))
    const part = records.find((item) => item.key === `part:${id(10)}`)!
    assert.deepInclude(
      part.proposed_values?.find((value) => value.field === 'parameter'),
      {
        used: 'provisional',
      },
    )
  })

  test('a Research MPN on a started Part with no MPN neither blocks nor is planned', () => {
    const records = partRecords(capture({ choice: { mode: 'create', spec } }), [
      researchJob(
        proposal(
          720,
          output('high', {
            manufacturer: {
              mpn: 'LM337T',
              company: {
                choice: 'existing',
                reference: ref(909),
                sources: [datasheet],
                confidence: 'high',
              },
              sources: [datasheet],
              confidence: 'high',
            },
          }),
        ),
      ),
    ])
    const shown = records.find((item) => item.type === 'manufacturer_part')
    assert.ok(shown, 'the provisional MPN has no record')
    assert.deepInclude(fieldOf(shown, 'mpn')!.origin, {
      used: 'provisional',
      reasons: ['unsearched'],
    })
    assert.isNull(records.find((item) => item.key === `stock_item:${lot}`)!.decision)
  })

  test('on an unstarted Part, Confirm all leaves a held MPN out, which stays proposed and held', () => {
    const lowMpn = examineIdentity({
      candidates: [
        {
          mpn: 'LM317T',
          manufacturer: 'National Semiconductor',
          confidence: 'low',
          sources: [photoRef],
        },
      ],
      questions: { mpn: material },
    })
    const records = partRecords(
      capture({ lot: { part_subject_id: null } }),
      [researchJob(proposal(720, output('high')))],
      HOLDING,
      lowMpn,
      { merged: merged('LM317T', 'National Semiconductor') },
    )
    const part = records.find((item) => item.key === `part:proposed:${lot}`)
    assert.ok(part, 'no proposed Part for the agent lot')
    assert.strictEqual(part.decision?.code, 'part_choice_required')
    assert.deepInclude(
      part.proposed_values?.find((value) => value.field === 'mpn'),
      {
        used: 'held',
      },
    )
    const started = part.confirm_all as { spec?: { manufacturer: unknown } } | undefined
    assert.ok(started?.spec, 'Confirm all starts no Part')
    assert.isNull(started.spec.manufacturer)
  })
})

/** Every pick of one item from each list. */
const combinations = <T>(lists: T[][]): T[][] =>
  lists.reduce<T[][]>((all, list) => all.flatMap((row) => list.map((item) => [...row, item])), [[]])

describe('Confirm all writes only what still waits for the operator', () => {
  const levels = ['high', 'medium', 'low']
  /** Question material for each Low field, which Examine must give. */
  const asking = (given: Record<string, string>) => {
    const low = Object.keys(given).filter((field) => given[field] === 'low')
    return low.length
      ? { questions: Object.fromEntries(low.map((field) => [field, material])) }
      : {}
  }

  /** Each agent value of the record by how it is used: proposed, or filling its field. */
  const uses = (records: BatchRecordDto[]) =>
    records.flatMap((record) => [
      ...(record.proposed_values ?? []).map((value) => ({ name: value.field, used: value.used })),
      ...record.fields.flatMap((field) =>
        (field.origin.kind === 'step' || field.origin.kind === 'estimate') && field.origin.used
          ? [{ name: field.name, used: field.origin.used }]
          : [],
      ),
    ])

  function check(records: BatchRecordDto[], written: readonly string[], drawn: string) {
    // A value that fills its field is no longer proposed, so its field says how sure it is and why.
    for (const { name, origin } of records.flatMap((record) => record.fields)) {
      if ((origin.kind === 'step' || origin.kind === 'estimate') && origin.used) {
        assert.isString(origin.confidence, `${drawn}: ${name} fills with no level`)
        assert.isDefined(origin.sources, `${drawn}: ${name} fills with no sources`)
      }
    }
    for (const { name, used } of uses(records)) {
      if (used === 'held' || used === 'accepted') {
        assert.notInclude(written, name, `${drawn}: Confirm all writes a ${used} ${name}`)
      }
      if (used === 'provisional') {
        assert.include(written, name, `${drawn}: Confirm all misses an unconfirmed ${name}`)
      }
    }
  }

  test('for a lot’s quantity and stock details, at every level under both settings', () => {
    for (const settings of [PROVISIONAL, HOLDING]) {
      for (const [count, pack, date, state] of combinations([levels, levels, levels, levels])) {
        const fact = (value: unknown, confidence: string) => ({
          value,
          confidence,
          sources: [photoRef],
          ...(confidence === 'low' ? { question: material } : {}),
        })
        const facts = examineFacts({
          quantity: { ...fact('50', count), basis: 'Counted from the photo.' },
          packaging: fact({ kind: 'tube', seal: 'opened' }, pack),
          date_code: fact('2318', date),
          condition: fact('damaged', state),
        })
        const everyField = {
          ...settings,
          important_fields: ['quantity', 'packaging', 'date_code', 'condition'],
        } as AgentDecisionSettingsDto
        const record = stockRecord(facts, everyField)
        const change = record.confirm_all as { quantity?: object; stock?: object } | undefined
        const written = [
          ...(change?.quantity ? ['quantity'] : []),
          // A condition is written as its InvenTree status too.
          ...Object.keys(change?.stock ?? {}).flatMap((key) =>
            key === 'condition' ? [key, 'status'] : key === 'base' ? [] : [key],
          ),
        ]
        const drawn = `${settings.low_confidence} ${count}/${pack}/${date}/${state}`
        check([record], written, drawn)
        // The mark describes the estimate, so it is written only with it.
        assert.strictEqual(
          written.includes('approximate'),
          written.includes('quantity'),
          `${drawn}: the approximate mark without its quantity`,
        )
        const shownCount = proposedOf(record, 'quantity')
        if (shownCount?.used === 'held') {
          assert.isUndefined(proposedOf(record, 'approximate'), `${drawn}: marks a held count`)
        }
      }
    }
  })

  test('for a Part’s description, parameter and identity, at every level under both settings', () => {
    for (const settings of [PROVISIONAL, HOLDING]) {
      for (const [text, value, mpn, maker] of combinations([levels, levels, levels, levels])) {
        const identity = examineIdentity({
          candidates: [{ mpn: 'LM317T', confidence: mpn, sources: [photoRef] }],
          maker: {
            name: 'National Semiconductor',
            method: 'text',
            confidence: maker,
            sources: [photoRef],
          },
          ...asking({ mpn, manufacturer: maker }),
        })
        const records = partRecords(
          capture({ choice: { mode: 'create', spec } }),
          [
            researchJob(
              proposal(
                720,
                output(value, {
                  description: { text: 'Regulator', sources: [datasheet], confidence: text },
                }),
              ),
            ),
          ],
          settings,
          identity,
          {
            merged: merged('LM317T', 'National Semiconductor'),
            keys: [{ kind: 'mpn', mpn: 'LM317T', manufacturer: 'National Semiconductor' }],
          },
        )
        const own = records.filter(
          (item) => item.part_ids.includes(id(10)) && item.type !== 'stock_item',
        )
        const change = own.find((item) => item.confirm_all)?.confirm_all as unknown as
          | {
              choice: {
                spec: { description?: string; parameters: object[]; manufacturer: unknown }
              }
            }
          | undefined
        const next = change?.choice.spec
        check(
          own,
          [
            ...(next?.description === undefined ? [] : ['description']),
            ...(next?.parameters.length ? ['parameter', 'value'] : []),
            ...(next?.manufacturer ? ['mpn', 'company'] : []),
          ],
          `${settings.low_confidence} ${text}/${value}/${mpn}/${maker}`,
        )
      }
    }
  })
})
