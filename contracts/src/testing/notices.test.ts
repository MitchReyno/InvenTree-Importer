import { createHash } from 'node:crypto'
import { assert, test } from 'vitest'
import { validate, type CaptureSnapshotDto } from '../index.ts'
import type { LotField } from '../lot-fields.ts'
import {
  valueInForce,
  valueOverride,
  valueRef,
  type RecordValue,
  type ReliedField,
  type ValueField,
} from '../value-in-force.ts'
import { TEST_IDS } from './ids.ts'
import { lotValues, overrideChange, valueChange } from './notices.ts'

const lot = TEST_IDS.lot
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

const observations = [
  {
    id: '40000000-0000-4000-8000-000000000909',
    model: 'company',
    pk: '12',
    mapping: { kind: 'company', manufacturer: true, supplier: false },
    target_context_id: TEST_IDS.targetContext,
    label: 'National Semiconductor',
    observed_at: '2026-12-01T00:00:00.000Z',
  },
] as unknown as CaptureSnapshotDto['observations']

/** An agent's selected value for a field, as `lotFields` places it. */
function agent(field: ValueField, value: unknown): LotField {
  return {
    key: field,
    field,
    step: 'examine',
    proposal_id: TEST_IDS.proposal,
    value,
    text: String(value),
    confidence: 'high',
    sources: 1,
    path: `examine-facts/1:${field}`,
    editable: true,
    determined: true,
    conflict: false,
    alternatives: [],
    asks: true,
    operator: false,
    notImportable: [],
  }
}

/** Per field: what the agent gave, the operator's value, and both as a revision words them. */
const OVERRIDES: [ValueField, unknown, RecordValue, string, string | null][] = [
  ['mpn', 'LM317T', 'LM317AT', 'LM317T', 'LM317AT'],
  [
    'manufacturer',
    'National Semiconductor',
    { name: 'Acme Widgets' },
    'National Semiconductor',
    'Acme Widgets',
  ],
  ['quantity', '500', '480', '500', '480'],
  [
    'packaging',
    { kind: ' bag ', seal: 'unknown' },
    { kind: 'reel', seal: 'sealed' },
    'bag',
    'reel, sealed',
  ],
  ['date_code', ' 2318 ', { cleared: true }, '2318', null],
  ['condition', 'factory sealed', 'damaged', 'Unopened', 'Damaged'],
]

test('an override’s pair is valueOverride’s over record values, its text what Review shows', () => {
  for (const [field, given, operator, agentText, operatorText] of OVERRIDES) {
    const input = {
      field,
      agent: agent(field, given),
      operator: { via: 'edit' as const, value: operator },
      observations,
    }
    const kept = valueInForce({ ...input, operator: undefined }).value as RecordValue
    const change = overrideChange({ field, agent: kept, operator, observations })
    validate('RevisionChange', change)
    assert.strictEqual(change.pair, valueOverride(input)?.pair, field)
    assert.strictEqual(change.agent_value, agentText, field)
    assert.strictEqual(change.operator_value, operatorText, field)
  }
  // A catalogue manufacturer is worded by its observation's label.
  const company = overrideChange({
    field: 'manufacturer',
    agent: { company_pk: '12' },
    operator: { name: 'Acme Widgets' },
    observations,
  })
  assert.strictEqual(company.agent_value, 'National Semiconductor')
  assert.strictEqual(overrideChange().pair, sha256('{"agent":"500","operator":"480"}'))
})

test('a value change’s reference is valueRef of the value in force, never of its text', () => {
  const values: [ReliedField, RecordValue | null, string | null][] = [
    ['quantity', '470', '470'],
    ['packaging', { kind: 'reel', seal: 'sealed' }, 'reel, sealed'],
    ['date_code', { unknown: true }, null],
    ['condition', 'unopened', 'Unopened'],
    ['condition', null, null],
  ]
  for (const [field, to, text] of values) {
    const operator = to === null ? undefined : { via: 'edit' as const, value: to }
    const inForce = valueInForce({ field, agent: undefined, operator, observations }).value
    const change = valueChange({ field, to })
    validate('RevisionChange', change)
    assert.strictEqual(change.ref, valueRef(lot, field, inForce), field)
    assert.strictEqual(change.to, text, field)
  }
  assert.strictEqual(
    valueChange({ to: '470' }).ref,
    sha256(`{"field":"quantity","lot_id":"${lot}","value":"470"}`),
  )
  // Cleared and unknown share no text, but not a reference.
  assert.notStrictEqual(
    valueChange({ field: 'date_code', to: { cleared: true } }).ref,
    valueChange({ field: 'date_code', to: { unknown: true } }).ref,
  )
})

test('lotValues works out each reference in the fields’ order', () => {
  const entry = lotValues({
    values: {
      packaging: { value: { kind: 'reel' }, from: { kind: 'operator' }, used: 'accepted' },
    },
  })
  validate('BriefPage', { schema_version: 'bench-intake-brief-page/1', index: 1, entries: [entry] })
  assert.deepEqual(
    entry.values.map((item) => [item.field, item.ref]),
    [
      ['quantity', sha256(`{"field":"quantity","lot_id":"${lot}","value":"10"}`)],
      ['packaging', sha256(`{"field":"packaging","lot_id":"${lot}","value":{"kind":"reel"}}`)],
      ['date_code', sha256(`{"field":"date_code","lot_id":"${lot}","value":null}`)],
      ['condition', sha256(`{"field":"condition","lot_id":"${lot}","value":null}`)],
    ],
  )
})

test('the builders refuse what no record value or field could be', () => {
  const refusals: [() => unknown, RegExp][] = [
    [() => overrideChange({ field: 'nos' as never }), /OverrideChange refuses/],
    [() => overrideChange({ extra: 1 } as never), /OverrideChange refuses/],
    [() => overrideChange({ operator: null as never }), /OverrideChange refuses/],
    [() => overrideChange({ field: 'packaging', agent: '500' }), /OverrideChange refuses/],
    [
      () =>
        overrideChange({
          field: 'manufacturer',
          agent: { company_pk: '99' },
          operator: { name: 'TI' },
        }),
      /OverrideChange refuses.*observations/,
    ],
    [() => valueChange({ field: 'mpn' as never }), /ValueChange refuses/],
    [() => valueChange(null as never), /ValueChange refuses/],
    [() => valueChange({ to: { kind: 'reel' } }), /ValueChange refuses/],
    [
      () => lotValues({ values: { quantity: { value: '5,000', from: null, used: 'blank' } } }),
      /LotValues refuses/,
    ],
    [() => lotValues({ values: { mpn: {} } } as never), /LotValues refuses/],
  ]
  for (const [build, refused] of refusals) {
    assert.throws(build, refused)
  }
})
