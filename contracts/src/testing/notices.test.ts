import { createHash } from 'node:crypto'
import { assert, test } from 'vitest'
import { validate, type CaptureSnapshotDto } from '../index.ts'
import {
  valueInForce,
  valueOverride,
  valueRef,
  type ReliedField,
  type ValueField,
  type ValueInput,
} from '../value-in-force.ts'
import { TEST_IDS } from './ids.ts'
import { agentField, lotValues, operatorValue, overrideChange, valueChange } from './notices.ts'

const lot = TEST_IDS.lot
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

const company = (manufacturer: boolean) =>
  [
    {
      id: '40000000-0000-4000-8000-000000000909',
      model: 'company',
      pk: '12',
      mapping: { kind: 'company', manufacturer, supplier: !manufacturer },
      target_context_id: TEST_IDS.targetContext,
      label: 'National Semiconductor',
      observed_at: '2026-12-01T00:00:00.000Z',
    },
  ] as unknown as CaptureSnapshotDto['observations']
const observations = company(true)

const input = (
  field: ValueField,
  agent: ValueInput['agent'],
  operator: ValueInput['operator'],
  known = observations,
): ValueInput => ({ field, agent, operator, observations: known })

/** Per field: Examine's value, the operator's as Capture holds it, and both as a revision words them. */
const OVERRIDES: [ValueField, unknown, unknown, string, string | null][] = [
  ['mpn', 'LM317T', 'LM317AT', 'LM317T', 'LM317AT'],
  [
    'manufacturer',
    'National Semiconductor',
    { name: 'Acme Widgets' },
    'National Semiconductor',
    'Acme Widgets',
  ],
  ['quantity', '500', { mode: 'set', value: '480' }, '500', '480'],
  [
    'packaging',
    { kind: ' bag ', seal: 'unknown' },
    { mode: 'set', value: { kind: 'reel', seal: 'sealed' } },
    'bag',
    'reel, sealed',
  ],
  ['date_code', ' 2318 ', { mode: 'clear' }, '2318', null],
  ['condition', 'factory sealed', { mode: 'set', value: 'damaged' }, 'Unopened', 'Damaged'],
]

test('an override is valueOverride’s over the field’s agent and operator values', () => {
  for (const [field, given, held, agentText, operatorText] of OVERRIDES) {
    const sides = input(field, agentField(field, given), operatorValue(field, held))
    const change = overrideChange({ input: sides })
    validate('RevisionChange', change)
    assert.strictEqual(change.pair, valueOverride(sides)?.pair, field)
    assert.strictEqual(change.agent_value, agentText, field)
    assert.strictEqual(change.operator_value, operatorText, field)
    assert.strictEqual(change.proposal_id, TEST_IDS.proposal, field)
  }
  const matched = overrideChange({
    input: input('mpn', agentField('mpn', 'LM317T'), operatorValue('mpn', 'LM317AT', 'match')),
  })
  assert.strictEqual(matched.via, 'match')
  // The control for a catalogue company: one mapped as a manufacturer is worded by its label.
  const catalogue = overrideChange({
    input: input(
      'manufacturer',
      agentField('manufacturer', 'Acme Widgets'),
      operatorValue('manufacturer', { company_pk: '12' }),
    ),
  })
  assert.strictEqual(catalogue.operator_value, 'National Semiconductor')
  assert.strictEqual(overrideChange().pair, sha256('{"agent":"500","operator":"480"}'))
})

test('a value change’s reference is valueRef of the value in force, never of its text', () => {
  const inputs: [ValueInput, string | null][] = [
    [input('quantity', undefined, operatorValue('quantity', { mode: 'set', value: '470' })), '470'],
    [
      input(
        'packaging',
        undefined,
        operatorValue('packaging', { mode: 'set', value: { kind: 'reel', seal: 'sealed' } }),
      ),
      'reel, sealed',
    ],
    [input('date_code', undefined, operatorValue('date_code', { mode: 'unknown' })), null],
    [input('date_code', agentField('date_code', ' 2318 '), undefined), '2318'],
    [
      input('condition', undefined, operatorValue('condition', { mode: 'set', value: 'unopened' })),
      'Unopened',
    ],
    [input('condition', undefined, undefined), null],
  ]
  for (const [sides, text] of inputs) {
    const field = sides.field as ReliedField
    const change = valueChange({ input: sides })
    validate('RevisionChange', change)
    assert.strictEqual(change.ref, valueRef(lot, field, valueInForce(sides).value), field)
    assert.strictEqual(change.to, text, field)
  }
  assert.strictEqual(
    valueChange({
      input: input('quantity', undefined, operatorValue('quantity', { mode: 'set', value: '470' })),
    }).ref,
    sha256(`{"field":"quantity","lot_id":"${lot}","value":"470"}`),
  )
  // Cleared and unknown share no text, but not a reference.
  const state = (mode: string) =>
    valueChange({ input: input('date_code', undefined, operatorValue('date_code', { mode })) }).ref
  assert.notStrictEqual(state('clear'), state('unknown'))
})

test('lotValues builds each slot from the value in force and BI-071’s use, in the fields’ order', () => {
  const entry = lotValues({
    settings: { low_confidence: 'provisional', important_fields: ['quantity', 'date_code'] },
    values: {
      packaging: { operator: operatorValue('packaging', { mode: 'set', value: { kind: 'reel' } }) },
      date_code: { agent: agentField('date_code') },
    },
  })
  validate('BriefPage', { schema_version: 'bench-intake-brief-page/1', index: 1, entries: [entry] })
  assert.deepEqual(
    entry.values.map((item) => [item.field, item.from?.kind ?? null, item.used, item.ref]),
    [
      [
        'quantity',
        'agent',
        'accepted',
        sha256(`{"field":"quantity","lot_id":"${lot}","value":"10"}`),
      ],
      [
        'packaging',
        'operator',
        'accepted',
        sha256(`{"field":"packaging","lot_id":"${lot}","value":{"kind":"reel"}}`),
      ],
      [
        'date_code',
        'agent',
        'held',
        sha256(`{"field":"date_code","lot_id":"${lot}","value":{"unknown":true}}`),
      ],
      ['condition', null, 'blank', sha256(`{"field":"condition","lot_id":"${lot}","value":null}`)],
    ],
  )
  // An undetermined date code that doesn't matter is blank, by the default settings.
  const unimportant = lotValues({ values: { date_code: { agent: agentField('date_code') } } })
  assert.strictEqual(unimportant.values[2].used, 'blank')
  // D1: Examine's value from a stale or withdrawn record stays in force, shown as not used.
  const stale = lotValues({
    values: { quantity: { agent: agentField('quantity', '10'), stale: true } },
  })
  assert.deepEqual([stale.values[0].value, stale.values[0].used], ['10', 'blank'])
  // The operator's value is accepted whether or not Examine's record is stale.
  const given = lotValues({
    values: {
      quantity: {
        agent: agentField('quantity', '10'),
        operator: operatorValue('quantity', { mode: 'set', value: '12' }),
        stale: true,
      },
    },
  })
  assert.deepEqual([given.values[0].value, given.values[0].used], ['12', 'accepted'])
})

test('no builder makes a state the server could not: each is a named refusal', () => {
  const quantity = (agent: string, operator: unknown) =>
    input('quantity', agentField('quantity', agent), operatorValue('quantity', operator))
  const refusals: [() => unknown, RegExp][] = [
    // Equal values are no override, whatever the packaging's key order.
    [
      () => overrideChange({ input: quantity('480', { mode: 'set', value: '480' }) }),
      /OverrideChange refuses.*no override/,
    ],
    [
      () =>
        overrideChange({
          input: input(
            'packaging',
            agentField('packaging', { kind: 'reel', seal: 'sealed' }),
            operatorValue('packaging', { mode: 'set', value: { seal: 'sealed', kind: 'reel' } }),
          ),
        }),
      /OverrideChange refuses.*no override/,
    ],
    [
      () => overrideChange({ input: input('quantity', agentField('quantity', '500'), undefined) }),
      /no override/,
    ],
    // A quantity Examine or Capture could not hold.
    [() => agentField('quantity', '5,000'), /AgentField refuses/],
    [() => operatorValue('quantity', { mode: 'set', value: '5,000' }), /OperatorValue refuses/],
    [
      () =>
        overrideChange({
          input: input('quantity', { ...agentField('quantity', '500'), value: '5,000' }, undefined),
        }),
      /OverrideChange refuses/,
    ],
    // A seal neither schema has.
    [() => agentField('packaging', { kind: 'reel', seal: 'bogus' }), /AgentField refuses/],
    [
      () => operatorValue('packaging', { mode: 'set', value: { kind: 'reel', seal: 'bogus' } }),
      /OperatorValue refuses/,
    ],
    // An agent never clears a value; it leaves it undetermined.
    [() => agentField('date_code', { cleared: true }), /AgentField refuses/],
    // A Match decision gives only an identity.
    [
      () => operatorValue('quantity', { mode: 'set', value: '480' }, 'match'),
      /OperatorValue refuses/,
    ],
    // A manufacturer given as packaging.
    [() => agentField('packaging', { name: 'Acme' }), /AgentField refuses/],
    [
      () => operatorValue('packaging', { mode: 'set', value: { name: 'Acme' } }),
      /OperatorValue refuses/,
    ],
    [
      () =>
        overrideChange({
          input: input('packaging', agentField('packaging', { kind: 'bag', seal: 'unknown' }), {
            via: 'edit',
            value: { name: 'Acme' },
          }),
        }),
      /OverrideChange refuses/,
    ],
    // An inheriting or unset selection gives nothing.
    [() => operatorValue('quantity', { mode: 'inherit' }), /OperatorValue refuses.*inherits/],
    [() => operatorValue('packaging', { mode: 'unset' }), /OperatorValue refuses.*unset/],
    // A manufacturer worded by a company not mapped as one.
    [
      () =>
        overrideChange({
          input: input(
            'manufacturer',
            agentField('manufacturer', 'Acme Widgets'),
            operatorValue('manufacturer', { company_pk: '12' }),
            company(false),
          ),
        }),
      /OverrideChange refuses.*no such manufacturer/,
    ],
    [
      () =>
        overrideChange({
          input: input(
            'manufacturer',
            agentField('manufacturer', 'LM317T'),
            operatorValue('manufacturer', { company_pk: '99' }),
          ),
        }),
      /OverrideChange refuses.*no such manufacturer/,
    ],
    [
      () => valueChange({ input: input('mpn', undefined, operatorValue('mpn', 'LM317AT')) }),
      /ValueChange refuses/,
    ],
    [() => valueChange(null as never), /ValueChange refuses/],
    [() => overrideChange({ extra: 1 } as never), /OverrideChange refuses/],
    [() => lotValues({ values: { mpn: {} } } as never), /LotValues refuses/],
    // `used` is the rule's, never an option; `stale` needs an Examine value.
    [
      () =>
        lotValues({
          values: { quantity: { agent: agentField('quantity', '10'), used: 'shown' } },
        } as never),
      /LotValues refuses/,
    ],
    [() => lotValues({ values: { quantity: { stale: true } } }), /LotValues refuses.*stale/],
    // An operator value is a value or a new-Part decision, never both or neither.
    [
      () =>
        overrideChange({
          input: input('quantity', agentField('quantity', '500'), {
            via: 'edit',
            value: '5,000',
            decision: 'new_part',
          } as never),
        }),
      /OverrideChange refuses/,
    ],
    [
      () =>
        overrideChange({
          input: input('mpn', agentField('mpn', 'LM317T'), {
            via: 'edit',
            decision: 'new_part',
          } as never),
        }),
      /OverrideChange refuses/,
    ],
    // A Match decision's manufacturer is a catalogue company, never a drafted name.
    [() => operatorValue('manufacturer', { name: 'Acme' }, 'match'), /OperatorValue refuses/],
  ]
  for (const [build, refused] of refusals) {
    assert.throws(build, refused)
  }
})
