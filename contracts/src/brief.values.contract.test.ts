import { assert, test } from 'vitest'
import { validate } from './index.ts'

const id = (n: number) => `7c3e1d04-92ab-4f6e-b81d-${n.toString(16).padStart(12, '0')}`
const digest = (c: string) => c.repeat(64)

const facts = { kind: 'agent', stage: 'examine', proposal_id: id(21) }
const values = {
  kind: 'values',
  lot_id: id(4),
  values: [
    { field: 'quantity', value: '5000', from: facts, used: 'accepted', ref: digest('a') },
    {
      field: 'packaging',
      value: { kind: 'reel', seal: 'sealed' },
      from: { kind: 'operator' },
      used: 'accepted',
      ref: digest('b'),
    },
    { field: 'date_code', value: { unknown: true }, from: facts, used: 'held', ref: digest('c') },
    { field: 'condition', value: null, from: null, used: 'blank', ref: digest('d') },
  ],
}
const page = (entry: object) => ({
  schema_version: 'bench-intake-brief-page/1',
  index: 1,
  entries: [entry],
})
const withValue = (index: number, changes: object) => ({
  ...values,
  values: values.values.map((item, at) => (at === index ? { ...item, ...changes } : item)),
})

test('a values entry gives each of the lot’s four facts in force, who gave it, its use and reference', () => {
  validate('BriefPage', page(values))
  validate(
    'BriefPage',
    page(withValue(0, { value: { cleared: true }, from: { kind: 'operator' } })),
  )
  // A packaging Keep can't confirm keeps its typed form, its seal unread.
  validate(
    'BriefPage',
    page(withValue(1, { value: { kind: 'cut tape', seal: 'unknown' }, from: facts })),
  )
  validate('BriefPage', page(withValue(3, { value: 'unopened', from: facts, used: 'provisional' })))
})

test('a values entry’s value, source and use agree, as BI-071’s rule gives them', () => {
  const operator = { kind: 'operator' }
  const valid: [number, object][] = [
    [0, { value: null, from: null, used: 'blank' }],
    [0, { value: { unknown: true }, from: operator, used: 'accepted' }],
    [0, { value: '10', from: facts, used: 'held' }],
    [2, { value: { unknown: true }, from: facts, used: 'blank' }],
    // D1: a value in force from a stale or withdrawn facts record is shown as not used.
    [0, { value: '10', from: facts, used: 'blank' }],
  ]
  for (const [index, changes] of valid) {
    validate('BriefPage', page(withValue(index, changes)))
  }
  const refused: [number, object][] = [
    // Nothing given is only blank, and has no source.
    [3, { used: 'held' }],
    [3, { from: facts }],
    [0, { value: null, from: facts, used: 'blank' }],
    // The operator's value is always accepted.
    [1, { used: 'provisional' }],
    // Examine never clears a value, and its four facts are never only shown.
    [0, { value: { cleared: true } }],
    [0, { used: 'shown' }],
    [2, { used: 'accepted' }],
  ]
  for (const [index, changes] of refused) {
    assert.throws(() => validate('BriefPage', page(withValue(index, changes))), /invalid_contract/)
  }
})

test('an operator value is one Capture can hold; Examine’s may be one Keep can’t confirm', () => {
  const operator = { kind: 'operator' }
  const cases: [number, unknown, unknown][] = [
    // The field's place, a value at Capture's limit, and one past it.
    [1, { kind: 'k'.repeat(50) }, { kind: 'k'.repeat(51) }],
    [1, { kind: 'reel', seal: 'opened' }, { kind: 'reel', seal: 'unknown' }],
    [2, '2'.repeat(100), '2'.repeat(101)],
    [3, 'damaged', 'sticky'],
  ]
  for (const [index, held, refused] of cases) {
    const given = (value: unknown, from: object) =>
      page(withValue(index, { value, from, used: 'accepted' }))
    validate('BriefPage', given(held, operator))
    assert.throws(() => validate('BriefPage', given(refused, operator)), /invalid_contract/)
    validate(
      'BriefPage',
      page(withValue(index, { value: refused, from: facts, used: 'provisional' })),
    )
  }
})

test('the four facts come only from Examine', () => {
  validate(
    'BriefPage',
    page(withValue(2, { from: { kind: 'agent', stage: 'examine', proposal_id: id(22) } })),
  )
  assert.throws(() =>
    validate(
      'BriefPage',
      page(withValue(2, { from: { kind: 'agent', stage: 'research', proposal_id: id(22) } })),
    ),
  )
})

test('a values entry holds each field once, in the order quantity, packaging, date code, condition', () => {
  const [quantity, packaging, dateCode, condition] = values.values
  // The control: the same four in order.
  validate('BriefPage', page({ ...values, values: [quantity, packaging, dateCode, condition] }))
  const condition2 = { ...dateCode, field: 'condition', value: 'unopened' }
  assert.throws(() =>
    validate(
      'BriefPage',
      page({ ...values, values: [quantity, packaging, condition2, condition] }),
    ),
  )
  assert.throws(() =>
    validate('BriefPage', page({ ...values, values: [packaging, quantity, dateCode, condition] })),
  )
})

test('a values entry refuses a missing or extra field, an identity field and a bad reference', () => {
  assert.throws(() => validate('BriefPage', page({ ...values, values: values.values.slice(0, 3) })))
  assert.throws(() =>
    validate('BriefPage', page({ ...values, values: [...values.values, values.values[0]] })),
  )
  assert.throws(() => validate('BriefPage', page(withValue(0, { field: 'mpn' }))))
  assert.throws(() => validate('BriefPage', page(withValue(0, { ref: 'a'.repeat(63) }))))
  assert.throws(() => validate('BriefPage', page(withValue(0, { used: 'confirmed' }))))
  assert.throws(() => validate('BriefPage', page(withValue(0, { value: '5,000' }))))
  assert.throws(() =>
    validate('BriefPage', page(withValue(0, { from: { kind: 'agent', stage: 'examine' } }))),
  )
  assert.throws(() =>
    validate('BriefPage', page(withValue(1, { value: { kind: 'reel', seal: 'wet' } }))),
  )
  assert.throws(() => validate('BriefPage', page(withValue(0, { reason: 'counted' }))))
})
