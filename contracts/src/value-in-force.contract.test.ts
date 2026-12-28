import { createHash } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { SEAL_STATES, STOCK_CONDITIONS } from './capture-stock.ts'
import { validate, type ExamineFactsV1Dto } from './index.ts'
import { lotFields } from './lot-fields.ts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  examineFacts,
  nextCapture,
  processingJob,
  processingSnapshot,
} from './testing/index.ts'
import {
  givenFact,
  operatorFactValue,
  valueInForce,
  valueOverride,
  valueRef,
  type ReliedField,
} from './value-in-force.ts'

const id = (n: number) => `5e1f0c2a-7b3d-4e8f-9a10-${n.toString(16).padStart(12, '0')}`
const LOT = id(110)
const OTHER_LOT = id(111)
const FACTS = id(1)

/** Written independently of the code under test: Node's SHA-256 over hand-written JSON. */
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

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
  }
}

describe('valueOverride', () => {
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
      operatorFactValue(capture({ quantity: { mode: 'unknown' } }), LOT, 'quantity'),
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

  test('a lot quantity left unset is not given; one cleared is', () => {
    assert.strictEqual(
      operatorFactValue(capture({ quantity: { mode: 'unset' } }), LOT, 'quantity'),
      undefined,
    )
    // The control: Review's own "Cleared".
    assert.deepEqual(operatorFactValue(capture({ quantity: { mode: 'clear' } }), LOT, 'quantity'), {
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

  test('an unknown stock detail is not given, as a merge of lots that disagree leaves it', () => {
    const unknown = { mode: 'unknown' }
    const read = capture(
      {},
      {
        defaults: { packaging: { mode: 'set', value: { kind: 'reel' } } },
        lots: [{ lot_id: LOT, packaging: unknown, batch: unknown, condition: unknown }],
      },
    )
    for (const field of ['packaging', 'date_code', 'condition'] as const) {
      assert.strictEqual(operatorFactValue(read, LOT, field), undefined, field)
    }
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
        const { value } = valueInForce({ field, agent: undefined, operator })
        const given = operator !== undefined
        return {
          field,
          value,
          from: given ? { kind: 'operator' } : null,
          used: given ? 'accepted' : 'blank',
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

describe('givenFact', () => {
  test('is what the field model places for each fact, in force under the same reference', () => {
    const facts = {
      packaging: {
        value: { kind: ' bag ', seal: 'unknown' as const },
        confidence: 'high' as const,
      },
      date_code: { determined: false as const, why: 'The label is torn.' },
      condition: { value: 'factory sealed', confidence: 'high' as const },
    }
    const read = capture({ quantity: { mode: 'set', value: '480' } })
    const expected = {
      quantity: '10',
      packaging: { kind: 'bag' },
      date_code: { unknown: true },
      condition: 'unopened',
    }
    for (const [field, value] of Object.entries(expected) as [ReliedField, never][]) {
      const { agent } = sides(field, facts, read)
      const given = givenFact(FACTS, examineFacts(facts), field)
      const [model, record] = [agent, given].map((item) =>
        valueInForce({ field, agent: item, operator: undefined }),
      )
      assert.deepEqual(record, model, field)
      assert.deepEqual(record.value, value, field)
    }
  })

  test('is none for a fact the record leaves out, or whose value no record can hold', () => {
    const blank = { value: ' ', confidence: 'high' as const }
    assert.isUndefined(givenFact(FACTS, examineFacts(), 'packaging'))
    assert.isUndefined(givenFact(FACTS, examineFacts({ date_code: blank }), 'date_code'))
    // The control: the same field with text.
    assert.isDefined(
      givenFact(FACTS, examineFacts({ date_code: { ...blank, value: 'x' } }), 'date_code'),
    )
  })
})
