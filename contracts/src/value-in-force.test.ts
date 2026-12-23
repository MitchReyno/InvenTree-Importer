import { createHash } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import type { AgentDecisionSettingsDto } from './agents.ts'
import { SEAL_STATES, STOCK_CONDITIONS } from './capture-stock.ts'
import { validate, type CaptureSnapshotDto, type ExamineFactsV1Dto } from './index.ts'
import { lotFields, type LotField } from './lot-fields.ts'
import { stockFactConfirm } from './records-stock.ts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  examineFacts,
  nextCapture,
  processingJob,
  processingSnapshot,
} from './testing/index.ts'
import { valueOutcome } from './value-outcome.ts'
import {
  coarseField,
  operatorFactValue,
  overridePair,
  valueInForce,
  valueOverride,
  valueRef,
  type OperatorValue,
  type ReliedField,
  type ValueField,
} from './value-in-force.ts'

const id = (n: number) => `5e1f0c2a-7b3d-4e8f-9a10-${n.toString(16).padStart(12, '0')}`
const LOT = id(110)
const OTHER_LOT = id(111)
const FACTS = id(1)
const IDENTITY = id(2)
const CONTEXT = id(3)

/** Written independently of the code under test: Node's SHA-256 over hand-written JSON. */
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

const observations = [
  {
    id: id(909),
    model: 'company',
    pk: '12',
    mapping: { kind: 'company', manufacturer: true, supplier: false },
    target_context_id: CONTEXT,
    label: 'National Semiconductor',
    observed_at: '2026-12-01T00:00:00.000Z',
  },
] as unknown as CaptureSnapshotDto['observations']

/** An agent's selected value for a field, as `lotFields` places it, changed by `overrides`. */
function agent(field: ValueField, value: unknown, overrides: Partial<LotField> = {}): LotField {
  const identity = field === 'mpn' || field === 'manufacturer'
  return {
    key: field,
    field,
    step: 'examine',
    proposal_id: identity ? IDENTITY : FACTS,
    value,
    text: String(value),
    confidence: 'high',
    sources: 1,
    path: identity ? 'examine-identity/2:candidates[]' : `examine-facts/1:${field}`,
    editable: true,
    determined: true,
    conflict: false,
    alternatives: [],
    asks: true,
    operator: false,
    notImportable: [],
    ...overrides,
  }
}

const undetermined = { value: null, text: '', determined: false, sources: 0 } as const

const inForce = (
  field: ValueField,
  given: LotField | undefined,
  operator: OperatorValue | undefined = undefined,
) => valueInForce({ field, agent: given, operator, observations })

/** A batch whose one lot was added with these fields, its stock and the quantity default. */
function capture(lot: object, stock?: object, quantityDefault: object = { mode: 'unset' }) {
  const created = captureSnapshot({
    defaults: { quantity: quantityDefault, location: { mode: 'unset' } } as never,
  })
  // `add_lot` writes the lot and its note in one event (`capture/capture.service.ts`).
  return nextCapture(created, { events: 1, batch: 1 }, (read) => ({
    ...read,
    lots: [captureLot({ id: LOT, ...lot })],
    notes: [...read.notes, captureNote({ id: id(412), subject_id: LOT })],
    ...(stock ? { stock: stock as never } : {}),
  }))
}

/** Both sides of one of a lot's four facts, from an Examine facts record and Capture. */
function sides(
  field: ReliedField,
  facts: Partial<ExamineFactsV1Dto>,
  read: ReturnType<typeof capture>,
) {
  const base = examineFacts()
  const record = examineFacts({
    subject_id: LOT,
    relies_on: {
      ...base.relies_on,
      sources: base.relies_on.sources.map((source) =>
        source.kind === 'observation_set' ? { ...source, lot_id: LOT } : source,
      ),
    },
    ...facts,
  })
  const job = processingJob({
    subject_id: null,
    stage: 'examine',
    state: 'ready',
    can_cancel: false,
    proposals: [
      { id: FACTS, message_id: id(4), value: record, currentness: { state: 'current' } },
    ] as never,
  })
  const placed = lotFields(
    { capture: read, processing: processingSnapshot(read, { jobs: [job] }) },
    LOT,
  )
  const given = placed.find((item) => item.key === field)
  assert.ok(given, `lotFields places no ${field}`)
  return {
    field,
    agent: given,
    operator: operatorFactValue(read, LOT, field),
    observations: read.observations,
  }
}

describe('valueRef', () => {
  test('is the SHA-256 of the lot, field and value, keys sorted', () => {
    assert.strictEqual(
      valueRef(LOT, 'quantity', '480'),
      sha256(`{"field":"quantity","lot_id":"${LOT}","value":"480"}`),
    )
    assert.strictEqual(
      valueRef(LOT, 'packaging', { kind: 'reel', seal: 'sealed' }),
      sha256(`{"field":"packaging","lot_id":"${LOT}","value":{"kind":"reel","seal":"sealed"}}`),
    )
    assert.strictEqual(
      valueRef(LOT, 'date_code', null),
      sha256(`{"field":"date_code","lot_id":"${LOT}","value":null}`),
    )
    assert.strictEqual(
      valueRef(LOT, 'condition', { cleared: true }),
      sha256(`{"field":"condition","lot_id":"${LOT}","value":{"cleared":true}}`),
    )
  })

  test('is equal for reordered keys, and differs for another lot or field', () => {
    const packaging = valueRef(LOT, 'packaging', { kind: 'reel', seal: 'sealed' })
    assert.strictEqual(valueRef(LOT, 'packaging', { seal: 'sealed', kind: 'reel' }), packaging)
    assert.notStrictEqual(
      valueRef(OTHER_LOT, 'packaging', { kind: 'reel', seal: 'sealed' }),
      packaging,
    )
    assert.notStrictEqual(valueRef(LOT, 'date_code', '480'), valueRef(LOT, 'quantity', '480'))
    assert.notStrictEqual(valueRef(LOT, 'quantity', '480'), valueRef(LOT, 'quantity', '500'))
  })

  test('none, cleared and unknown are three references', () => {
    const refs = [null, { cleared: true as const }, { unknown: true as const }].map((value) =>
      valueRef(LOT, 'date_code', value),
    )
    assert.strictEqual(new Set(refs).size, 3)
  })

  test('could not determine and unknown are one reference', () => {
    const agentRef = valueRef(
      LOT,
      'date_code',
      inForce('date_code', agent('date_code', null, undetermined)).value,
    )
    assert.strictEqual(agentRef, valueRef(LOT, 'date_code', { unknown: true }))
  })
})

describe('overridePair', () => {
  test('is the SHA-256 of the agent and operator values, keys sorted', () => {
    assert.strictEqual(overridePair('500', '480'), sha256('{"agent":"500","operator":"480"}'))
    assert.strictEqual(
      overridePair({ unknown: true }, '2318'),
      sha256('{"agent":{"unknown":true},"operator":"2318"}'),
    )
    assert.strictEqual(
      overridePair({ seal: 'sealed', kind: 'bag' }, { kind: 'reel' }),
      sha256('{"agent":{"kind":"bag","seal":"sealed"},"operator":{"kind":"reel"}}'),
    )
    assert.notStrictEqual(overridePair('480', '500'), overridePair('500', '480'))
  })
})

describe('valueInForce', () => {
  test('the operator’s value stands over the agent’s', () => {
    assert.deepEqual(inForce('quantity', agent('quantity', '500'), { via: 'edit', value: '480' }), {
      field: 'quantity',
      value: '480',
      from: { kind: 'operator', via: 'edit' },
    })
  })

  test('cleared and unknown are the operator’s values', () => {
    assert.deepEqual(
      inForce('packaging', agent('packaging', { kind: 'bag', seal: 'sealed' }), {
        via: 'edit',
        value: { cleared: true },
      }).value,
      { cleared: true },
    )
    assert.deepEqual(
      inForce('date_code', agent('date_code', '2318'), { via: 'answer', value: { unknown: true } }),
      { field: 'date_code', value: { unknown: true }, from: { kind: 'operator', via: 'answer' } },
    )
  })

  test('a Match decision linking a Part gives its value; a new-Part decision leaves the agent’s', () => {
    const examine = agent('mpn', 'LM317T')
    assert.deepEqual(inForce('mpn', examine, { via: 'match', value: 'LM317AT' }), {
      field: 'mpn',
      value: 'LM317AT',
      from: { kind: 'operator', via: 'match' },
    })
    assert.deepEqual(inForce('mpn', examine, { via: 'match', decision: 'new_part' }), {
      field: 'mpn',
      value: 'LM317T',
      from: { kind: 'agent', step: 'examine', proposal_id: IDENTITY },
    })
  })

  test('the agent’s selected value is in force whatever its outcome', () => {
    const holding: AgentDecisionSettingsDto = {
      low_confidence: 'holding',
      important_fields: ['quantity', 'packaging'],
    }
    const cases: [string, LotField, string][] = [
      ['accepted', agent('quantity', '500'), 'accepted'],
      ['provisional', agent('quantity', '500', { confidence: 'medium' }), 'provisional'],
      ['held', agent('quantity', '500', { confidence: 'low' }), 'held'],
      ['shown only', agent('mpn', '500', { shownOnly: 'identity_incomplete' }), 'shown'],
      ['not importable', agent('mpn', '500', { notImportable: ['unsearched'] }), 'provisional'],
      ['blank', agent('condition', null, { ...undetermined }), 'blank'],
    ]
    for (const [name, field, used] of cases) {
      // Each case is a distinct outcome, so the value in force is shown not to depend on it.
      assert.strictEqual(valueOutcome(field, holding).used, used, name)
      assert.deepEqual(
        inForce(field.field as ValueField, field).from,
        { kind: 'agent', step: 'examine', proposal_id: field.proposal_id },
        name,
      )
    }
    assert.strictEqual(
      inForce('quantity', agent('quantity', '500', { confidence: 'low' })).value,
      '500',
    )
  })

  test('could not determine is unknown', () => {
    assert.deepEqual(inForce('mpn', agent('mpn', null, undetermined)).value, { unknown: true })
    assert.deepEqual(inForce('quantity', agent('quantity', null, undetermined)).value, {
      unknown: true,
    })
  })

  test('nothing given is none', () => {
    assert.deepEqual(inForce('condition', undefined), {
      field: 'condition',
      value: null,
      from: null,
    })
  })

  test('a packaging, date code and condition are in the form their Keep confirms', () => {
    const raw = { kind: ' cut tape ', seal: 'unknown' }
    const keep = stockFactConfirm('packaging', raw)!.confirm
    assert.deepEqual(inForce('packaging', agent('packaging', raw)).value, { kind: 'cut tape' })
    assert.deepEqual(
      inForce('packaging', agent('packaging', raw)).value,
      (keep as { packaging: { value: unknown } }).packaging.value,
    )
    const sealed = { kind: 'reel', seal: 'sealed' }
    assert.deepEqual(inForce('packaging', agent('packaging', sealed)).value, sealed)
    assert.strictEqual(inForce('date_code', agent('date_code', ' 2318 ')).value, '2318')
    assert.strictEqual(inForce('condition', agent('condition', 'factory sealed')).value, 'unopened')
  })

  test('a value its Keep can’t confirm keeps its typed form', () => {
    const long = '2'.repeat(101)
    assert.ok('blocked' in stockFactConfirm('date_code', long)!.confirm)
    assert.strictEqual(inForce('date_code', agent('date_code', long)).value, long)
    assert.strictEqual(inForce('condition', agent('condition', 'sticky')).value, 'sticky')
  })

  test('a manufacturer in the catalogue is its company; one to be drafted is its name', () => {
    assert.deepEqual(
      inForce('manufacturer', agent('manufacturer', 'National Semiconductor')).value,
      {
        company_pk: '12',
      },
    )
    assert.deepEqual(inForce('manufacturer', agent('manufacturer', ' Acme Widgets ')).value, {
      name: 'Acme Widgets',
    })
  })

  test('refuses a field the model selected under another key', () => {
    assert.throws(
      () => inForce('mpn', agent('mpn', 'LM317T', { key: 'research_mpn', step: 'research' })),
      /value_field_mismatch/,
    )
  })
})

describe('valueOverride', () => {
  test('the operator’s different value is an override with its pair', () => {
    assert.deepEqual(
      valueOverride({
        field: 'quantity',
        agent: agent('quantity', '500'),
        operator: { via: 'edit', value: '480' },
        observations,
      }),
      { agent: '500', operator: '480', pair: sha256('{"agent":"500","operator":"480"}') },
    )
  })

  const stock = (own: object) => capture({}, { defaults: {}, lots: [{ lot_id: LOT, ...own }] })

  test('each fact Examine published and Capture holds is compared in the record’s form', () => {
    const facts = {
      packaging: {
        value: { kind: ' bag ', seal: 'unknown' as const },
        confidence: 'high' as const,
      },
      date_code: { value: ' 2318 ', confidence: 'high' as const },
      condition: { value: 'factory sealed', confidence: 'high' as const },
    }
    const cases: [ReliedField, ReturnType<typeof capture>, string][] = [
      [
        'quantity',
        capture({ quantity: { mode: 'set', value: '480' } }),
        '{"agent":"10","operator":"480"}',
      ],
      [
        'packaging',
        stock({ packaging: { mode: 'set', value: { kind: 'reel', seal: 'sealed' } } }),
        '{"agent":{"kind":"bag"},"operator":{"kind":"reel","seal":"sealed"}}',
      ],
      [
        'date_code',
        stock({ batch: { mode: 'clear' } }),
        '{"agent":"2318","operator":{"cleared":true}}',
      ],
      [
        'condition',
        stock({ condition: { mode: 'set', value: 'damaged' } }),
        '{"agent":"unopened","operator":"damaged"}',
      ],
    ]
    for (const [field, read, pair] of cases) {
      const found = valueOverride(sides(field, facts, read))
      assert.deepEqual(found, { ...JSON.parse(pair), pair: sha256(pair) }, field)
    }
  })

  test('packaging with its keys in another order is the same value', () => {
    const facts = {
      packaging: { value: { kind: 'reel', seal: 'sealed' as const }, confidence: 'high' as const },
    }
    const held = (seal: string) =>
      valueOverride(
        sides(
          'packaging',
          facts,
          stock({ packaging: { mode: 'set', value: { seal, kind: 'reel' } } }),
        ),
      )
    assert.strictEqual(held('sealed'), null)
    // The control: only the seal differs.
    assert.notStrictEqual(held('opened'), null)
  })

  test('an answer for a field the agent could not determine is an override', () => {
    assert.deepEqual(
      valueOverride({
        field: 'date_code',
        agent: agent('date_code', null, undetermined),
        operator: { via: 'answer', value: '2318' },
        observations,
      })?.agent,
      { unknown: true },
    )
  })

  test('keeping or confirming the agent’s value is no override', () => {
    const keep = (field: ValueField, given: LotField, value: OperatorValue) =>
      valueOverride({ field, agent: given, operator: value, observations })
    assert.strictEqual(
      keep('quantity', agent('quantity', '500'), { via: 'answer', value: '500' }),
      null,
    )
    assert.strictEqual(
      keep('packaging', agent('packaging', { kind: 'reel', seal: 'unknown' }), {
        via: 'edit',
        value: { kind: 'reel' },
      }),
      null,
    )
    assert.strictEqual(
      keep('condition', agent('condition', 'factory sealed'), { via: 'edit', value: 'unopened' }),
      null,
    )
    assert.strictEqual(
      keep('manufacturer', agent('manufacturer', 'National Semiconductor'), {
        via: 'edit',
        value: { company_pk: '12' },
      }),
      null,
    )
    assert.strictEqual(
      keep('manufacturer', agent('manufacturer', 'Acme Widgets'), {
        via: 'edit',
        value: { name: 'Acme Widgets' },
      }),
      null,
    )
    assert.strictEqual(
      keep('date_code', agent('date_code', null, undetermined), {
        via: 'answer',
        value: { unknown: true },
      }),
      null,
    )
    // The control: a different value is one.
    assert.notStrictEqual(
      keep('condition', agent('condition', 'factory sealed'), { via: 'edit', value: 'ok' }),
      null,
    )
  })

  test('no override without both an agent value and the operator’s', () => {
    assert.strictEqual(
      valueOverride({
        field: 'quantity',
        agent: undefined,
        operator: { via: 'edit', value: '480' },
        observations,
      }),
      null,
    )
    assert.strictEqual(
      valueOverride({
        field: 'quantity',
        agent: agent('quantity', '500'),
        operator: undefined,
        observations,
      }),
      null,
    )
    assert.strictEqual(
      valueOverride({
        field: 'mpn',
        agent: agent('mpn', 'LM317T'),
        operator: { via: 'match', decision: 'new_part' },
        observations,
      }),
      null,
    )
  })
})

describe('operatorFactValue', () => {
  test('the lot’s own value, cleared or unknown', () => {
    assert.deepEqual(
      operatorFactValue(capture({ quantity: { mode: 'set', value: '480' } }), LOT, 'quantity'),
      {
        via: 'edit',
        value: '480',
      },
    )
    assert.deepEqual(
      operatorFactValue(
        capture({}, { defaults: {}, lots: [{ lot_id: LOT, packaging: { mode: 'clear' } }] }),
        LOT,
        'packaging',
      ),
      { via: 'edit', value: { cleared: true } },
    )
    assert.deepEqual(
      operatorFactValue(
        capture({}, { defaults: {}, lots: [{ lot_id: LOT, batch: { mode: 'unknown' } }] }),
        LOT,
        'date_code',
      ),
      { via: 'edit', value: { unknown: true } },
    )
    assert.deepEqual(
      operatorFactValue(
        capture(
          {},
          { defaults: {}, lots: [{ lot_id: LOT, condition: { mode: 'set', value: 'damaged' } }] },
        ),
        LOT,
        'condition',
        'answer',
      ),
      { via: 'answer', value: 'damaged' },
    )
  })

  test('a lot quantity left unset is given, as `quantityGiven` reads it, and is no value', () => {
    assert.deepEqual(operatorFactValue(capture({ quantity: { mode: 'unset' } }), LOT, 'quantity'), {
      via: 'edit',
      value: { cleared: true },
    })
  })

  test('an inherited set default, as BI-071’s rule 1 reads it', () => {
    const reel = { kind: 'reel', seal: 'sealed' }
    assert.deepEqual(
      operatorFactValue(
        capture({}, { defaults: { packaging: { mode: 'set', value: reel } }, lots: [] }),
        LOT,
        'packaging',
      ),
      { via: 'edit', value: reel },
    )
    assert.deepEqual(
      operatorFactValue(capture({}, undefined, { mode: 'set', value: '100' }), LOT, 'quantity'),
      {
        via: 'edit',
        value: '100',
      },
    )
    // Only a set stock default is given, as `decided` reads it.
    assert.strictEqual(
      operatorFactValue(
        capture({}, { defaults: { packaging: { mode: 'clear' } }, lots: [] }),
        LOT,
        'packaging',
      ),
      undefined,
    )
    // An agent lot never takes the batch's quantity default.
    assert.strictEqual(
      operatorFactValue(
        capture({ origin: 'agent' }, undefined, { mode: 'set', value: '100' }),
        LOT,
        'quantity',
      ),
      undefined,
    )
  })

  test('a stock selection left unset gives nothing, even over a set default', () => {
    const defaults = { packaging: { mode: 'set', value: { kind: 'reel' } } }
    const read = (own: object) => capture({}, { defaults, lots: [{ lot_id: LOT, ...own }] })
    assert.strictEqual(
      operatorFactValue(read({ packaging: { mode: 'unset' } }), LOT, 'packaging'),
      undefined,
    )
    // The control: inheriting takes the default.
    assert.deepEqual(operatorFactValue(read({}), LOT, 'packaging'), {
      via: 'edit',
      value: { kind: 'reel' },
    })
  })

  test('every form Capture can hold is one the brief’s values entry takes', () => {
    const fields = ['quantity', 'packaging', 'date_code', 'condition'] as const
    const set = (values: [string, unknown, string, unknown]) => {
      const [quantity, packaging, batch, condition] = values.map((value) => ({
        mode: 'set',
        value,
      }))
      return capture(
        { quantity },
        { defaults: {}, lots: [{ lot_id: LOT, packaging, batch, condition }] },
      )
    }
    const state = (mode: string) =>
      capture(
        { quantity: { mode } },
        {
          defaults: {},
          lots: [{ lot_id: LOT, packaging: { mode }, batch: { mode }, condition: { mode } }],
        },
      )
    const reads = [
      ...STOCK_CONDITIONS.map((condition) =>
        set(['9999999999999.999999', { kind: 'k'.repeat(50) }, 'b'.repeat(100), condition]),
      ),
      ...SEAL_STATES.map((seal) => set(['1', { kind: 'reel', seal }, '2318', 'ok'])),
      state('clear'),
      state('unknown'),
    ]
    for (const read of reads) {
      const values = fields.map((field) => {
        const operator = operatorFactValue(read, LOT, field)
        const { value } = valueInForce({ field, agent: undefined, operator, observations: [] })
        return {
          field,
          value,
          from: { kind: 'operator' },
          used: 'accepted',
          ref: valueRef(LOT, field, value),
        }
      })
      validate('BriefPage', {
        schema_version: 'bench-intake-brief-page/1',
        index: 1,
        entries: [{ kind: 'values', lot_id: LOT, values }],
      })
    }
  })

  test('nothing given is undefined', () => {
    assert.strictEqual(operatorFactValue(capture({}), LOT, 'quantity'), undefined)
    assert.strictEqual(operatorFactValue(capture({}), LOT, 'packaging'), undefined)
    assert.strictEqual(operatorFactValue(capture({}), LOT, 'date_code'), undefined)
    assert.strictEqual(operatorFactValue(capture({}), LOT, 'condition'), undefined)
    assert.strictEqual(operatorFactValue(capture({}), OTHER_LOT, 'quantity'), undefined)
  })
})

test('MPN and manufacturer are the identity; the four facts are the quantity', () => {
  assert.deepEqual(
    (['mpn', 'manufacturer', 'quantity', 'packaging', 'date_code', 'condition'] as const).map(
      coarseField,
    ),
    ['identity', 'identity', 'quantity', 'quantity', 'quantity', 'quantity'],
  )
})
