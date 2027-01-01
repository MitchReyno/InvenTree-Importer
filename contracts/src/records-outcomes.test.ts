import { assert, test } from 'vitest'
import type { LotField } from './lot-fields.ts'
import type { RecordProposedValueDto } from './records.ts'
import {
  agentOrigin,
  agentStock,
  agentStockFields,
  askedLines,
  agentIssues,
  lotAgentUse,
  partAgentValues,
  stockSources,
  usedValues,
} from './records-outcomes.ts'
import type { FieldOutcome, ValueOutcome } from './value-outcome.ts'

const proposalId = '3c8d2e51-6e3b-4f9c-8d22-000000000280'

function outcome(
  field: LotField['field'],
  used: ValueOutcome['used'],
  extra: Partial<ValueOutcome> & { asks?: boolean } = {},
): FieldOutcome {
  const { asks = true, ...rest } = extra
  return {
    field: { key: field, field, asks } as LotField,
    outcome: { used, from: 'agent', reasons: [], asked: false, ...rest },
  }
}

const proposed = (
  field: RecordProposedValueDto['field'],
  value: string,
): RecordProposedValueDto => ({
  field,
  label: field,
  value,
  step: 'examine',
  proposal_id: proposalId,
  confidence: 'high',
  state: 'proposed',
  confirm: null,
})

test('held values lead, and unconfirmed ones are raised beside them, each naming its fields', () => {
  const issues = agentIssues(
    lotAgentUse([
      outcome('packaging', 'provisional', { reasons: ['medium'] }),
      outcome('quantity', 'held'),
      outcome('date_code', 'held'),
    ]),
  )
  assert.deepEqual(issues, [
    {
      code: 'field_unanswered',
      detail: 'Answer the questions about this lot’s quantity and date code before approving it.',
    },
    {
      code: 'value_unconfirmed',
      detail: 'Confirm or replace the lot’s unconfirmed packaging before approving it.',
    },
  ])
})

test('the operator’s values and values in fields that don’t ask decide nothing', () => {
  const operator: FieldOutcome = {
    ...outcome('quantity', 'accepted'),
    outcome: { used: 'accepted', from: 'operator', reasons: [], asked: false },
  }
  assert.isEmpty(
    agentIssues(lotAgentUse([operator, outcome('condition', 'provisional', { asks: false })])),
  )
})

test('three unconfirmed values are listed in order', () => {
  const [decision] = agentIssues(
    lotAgentUse([
      outcome('mpn', 'provisional'),
      outcome('manufacturer', 'provisional'),
      outcome('condition', 'provisional'),
    ]),
  )
  assert.strictEqual(
    decision.detail,
    'Confirm or replace the lot’s 3 unconfirmed values (MPN, manufacturer and condition) before approving them.',
  )
})

test('an asked field’s line says what it holds', () => {
  assert.deepEqual(
    askedLines([
      outcome('mpn', 'held', { asked: true, holds: { stages: true, approval: true } }),
      outcome('quantity', 'held', { asked: true, holds: { stages: false, approval: true } }),
      outcome('packaging', 'provisional', { asked: true }),
      outcome('condition', 'accepted'),
    ]),
    [
      { field: 'mpn', line: 'holds_stages' },
      { field: 'quantity', line: 'holds_approval' },
      { field: 'packaging', line: 'question' },
    ],
  )
  assert.isUndefined(askedLines([outcome('condition', 'accepted')]))
})

test('only an agent value used to fill its field marks an origin', () => {
  const step = { kind: 'step' as const, step: 'examine' as const, proposal_id: proposalId }
  assert.deepEqual(agentOrigin(step, outcome('quantity', 'accepted').outcome), {
    ...step,
    used: 'accepted',
  })
  assert.deepEqual(agentOrigin(step, outcome('quantity', 'held').outcome), step)
  assert.deepEqual(agentOrigin({ kind: 'operator' }, outcome('quantity', 'accepted').outcome), {
    kind: 'operator',
  })
})

test('an accepted value leaves the proposals; a suggestion beside the operator’s value stays', () => {
  const values = [
    proposed('packaging', 'Tube'),
    { ...proposed('batch', '2019'), state: 'suggestion' as const },
    proposed('condition', 'Damaged'),
  ]
  const used = usedValues(
    [
      outcome('packaging', 'accepted'),
      outcome('date_code', 'accepted'),
      outcome('condition', 'provisional', { reasons: ['medium'] }),
    ],
    values,
    () => true,
  )
  assert.deepEqual(
    used.map((value) => [value.field, value.used]),
    [
      ['batch', undefined],
      ['condition', 'provisional'],
    ],
  )
})

test('a fill never replaces a field the lot already holds', () => {
  const filled = agentStockFields(
    [outcome('packaging', 'accepted'), outcome('date_code', 'accepted')],
    [{ name: 'batch', value: '2020', origin: { kind: 'operator' } }],
    [proposed('packaging', 'Tube'), proposed('batch', '2019')],
  )
  assert.deepEqual(
    filled.map((field) => [field.name, field.value]),
    [['packaging', 'Tube']],
  )
})

test('a lot binds the values that fill its fields, and plans only an accepted estimate', () => {
  const text = (item: FieldOutcome, value: string) => ({
    ...item,
    field: { ...item.field, text: value },
  })
  const use = lotAgentUse([
    text(outcome('quantity', 'provisional', { reasons: ['medium'] }), '50'),
    text(outcome('packaging', 'accepted'), 'Tube'),
    text(outcome('condition', 'shown'), 'Used'),
  ])
  assert.deepEqual(use, {
    values: [
      { key: 'packaging', value: 'Tube', used: 'accepted' },
      { key: 'quantity', value: '50', used: 'provisional' },
    ],
    held: [],
    unconfirmed: ['quantity'],
  })
  assert.strictEqual(lotAgentUse([text(outcome('quantity', 'accepted'), '50')])?.quantity, '50')
  assert.isUndefined(lotAgentUse([text(outcome('condition', 'shown'), 'Used')]))
})

test('an accepted value that fills nothing stays proposed as it was', () => {
  const value = proposed('mpn', 'LM317T')
  assert.deepEqual(
    usedValues([outcome('mpn', 'accepted')], [value], () => false),
    [value],
  )
})

test('a stock item’s sources are its accepted agent values, not its Part’s or a doubtful one', () => {
  const from = (item: FieldOutcome): FieldOutcome => ({
    ...item,
    field: { ...item.field, step: 'examine', proposal_id: proposalId },
  })
  const operator: FieldOutcome = {
    ...outcome('condition', 'accepted'),
    outcome: { used: 'accepted', from: 'operator', reasons: [], asked: false },
  }
  assert.deepEqual(
    stockSources(
      [
        outcome('quantity', 'accepted'),
        outcome('date_code', 'provisional'),
        outcome('mpn', 'accepted'),
        operator,
      ].map(from),
    ),
    [{ field: 'quantity', step: 'examine', proposal_id: proposalId }],
  )
})

test('a Part’s review values are the agent’s used ones, without the stock item’s', () => {
  const text = (item: FieldOutcome, value: string): FieldOutcome => ({
    ...item,
    field: { ...item.field, text: value },
  })
  assert.deepEqual(
    partAgentValues([
      text(outcome('description', 'provisional'), 'A crystal'),
      text(outcome('mpn', 'held'), 'ABM3'),
      text(outcome('quantity', 'accepted'), '50'),
    ]),
    [{ key: 'description', value: 'A crystal', used: 'provisional' }],
  )
})

test('the same values given in another order are the same review values', () => {
  const values = [
    { ...outcome('description', 'accepted') },
    { ...outcome('mpn', 'provisional') },
    { ...outcome('category', 'accepted') },
  ]
  assert.deepEqual(partAgentValues(values), partAgentValues([...values].reverse()))
  assert.deepEqual(lotAgentUse(values)!.values, lotAgentUse([...values].reverse())!.values)
})

test('accepted agent facts fill stock details as confirming each would set it', () => {
  const fact = (
    field: LotField['field'],
    value: unknown,
    used: ValueOutcome['used'] = 'accepted',
    from: ValueOutcome['from'] = 'agent',
  ): FieldOutcome => {
    const item = outcome(field, used, { from })
    return { ...item, field: { ...item.field, value } as LotField }
  }
  assert.deepEqual(
    agentStock([
      fact('date_code', '9402'),
      fact('packaging', { kind: 'Tube', seal: 'sealed' }),
      fact('condition', 'damaged'),
      fact('quantity', '50'),
      fact('mpn', 'ABM3'),
    ]),
    { batch: '9402', packaging: { kind: 'Tube', seal: 'sealed' }, condition: 'damaged' },
  )
  const unused = [
    fact('date_code', '9402', 'provisional'),
    fact('date_code', '9402', 'held'),
    fact('date_code', '9402', 'accepted', 'operator'),
    // Longer than InvenTree's packaging column, so Confirm refuses it too.
    fact('packaging', { kind: 'x'.repeat(200) }),
  ]
  for (const item of unused) {
    assert.isUndefined(agentStock([item]), JSON.stringify(item))
  }
  assert.isUndefined(agentStock([]))
})

test('an MPN and its manufacturer are used no further than each other, saying which one waits', () => {
  const used = (mpn: ValueOutcome['used'], manufacturer: ValueOutcome['used']) => {
    const outcomes = [
      outcome('mpn', mpn, { reasons: mpn === 'provisional' ? ['low'] : [] }),
      outcome('manufacturer', manufacturer, {
        reasons: manufacturer === 'provisional' ? ['medium'] : [],
      }),
    ]
    const value = {
      ...proposed('mpn', 'LTST-C191KRKT'),
      manufacturer: { value: 'Lite-On', step: 'examine' as const },
    }
    const [pair] = usedValues(outcomes, [value], () => false)

    const use = (item: typeof pair | typeof pair.manufacturer) => [
      item?.used,
      item?.reasons,
      item?.waits_on,
    ]

    return { mpn: use(pair), manufacturer: use(pair.manufacturer) }
  }

  // A sure manufacturer waits for its doubtful MPN, and never borrows the MPN's reasons.
  assert.deepEqual(used('provisional', 'accepted'), {
    mpn: ['provisional', ['low'], undefined],
    manufacturer: ['provisional', undefined, 'mpn'],
  })
  assert.deepEqual(used('accepted', 'held'), {
    mpn: ['held', undefined, 'manufacturer'],
    manufacturer: ['held', undefined, undefined],
  })
  // Two doubtful values each have a reason of their own.
  assert.deepEqual(used('provisional', 'provisional'), {
    mpn: ['provisional', ['low'], undefined],
    manufacturer: ['provisional', ['medium'], undefined],
  })
})

test('a value says approval waits for it exactly when Review’s issue names its lot', () => {
  const blocksOf = (mpnAsks: boolean, makerAsks: boolean, maker: ValueOutcome['used']) => {
    const outcomes = [
      outcome('mpn', 'provisional', { asks: mpnAsks }),
      outcome('manufacturer', maker, { asks: makerAsks }),
    ]
    const value = {
      ...proposed('mpn', 'LTST-C191KRKT'),
      manufacturer: { value: 'Lite-On', step: 'examine' as const },
    }
    const [pair] = usedValues(outcomes, [value], () => false)
    const issue = agentIssues(lotAgentUse(outcomes)).length > 0
    return [issue, pair.blocks === true, pair.manufacturer?.blocks === true]
  }
  // Examine's identity asks; Research's doesn't.
  assert.deepEqual(blocksOf(true, true, 'accepted'), [true, true, true])
  assert.deepEqual(blocksOf(false, false, 'accepted'), [false, false, false])
  assert.deepEqual(blocksOf(false, true, 'provisional'), [true, true, true])
  assert.deepEqual(blocksOf(false, true, 'accepted'), [false, false, false])
})
