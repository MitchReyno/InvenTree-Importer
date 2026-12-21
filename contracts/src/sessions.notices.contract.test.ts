import { assert, describe, test } from 'vitest'
import { validate } from './index.ts'

const id = (n: number) => `6a2b9c4d-1e3f-4a5b-8c6d-${n.toString(16).padStart(12, '0')}`
const digest = (c: string) => c.repeat(64)

const override = {
  kind: 'override',
  lot_id: id(10),
  field: 'quantity',
  proposal_id: id(21),
  agent_value: '500',
  operator_value: '480',
  via: 'edit',
  pair: digest('a'),
}
const value = {
  kind: 'value',
  lot_id: id(10),
  field: 'packaging',
  to: 'reel, sealed',
  ref: digest('b'),
}

const revision = (changes: object[]) => ({
  id: id(20),
  seq: '7',
  created_at: '2026-12-22T01:02:03.000Z',
  kind: 'revision',
  payload: {
    schema_version: 'bench-intake-revision/2',
    fields: ['quantity'],
    reason: 'The operator set this lot’s quantity to 480; you gave 500. Their value stands.',
    changes,
    source: { kind: 'operator', actor_id: id(22) },
    brief_revision: '12',
  },
})

describe('override changes', () => {
  test('name the lot, field, proposal, both values, how the operator gave it and the pair', () => {
    validate('RevisionChange', override)
    validate('SessionInboxItem', revision([override]))
    for (const field of [
      'mpn',
      'manufacturer',
      'quantity',
      'packaging',
      'date_code',
      'condition',
    ]) {
      validate('RevisionChange', { ...override, field })
    }
    for (const via of ['edit', 'answer', 'match']) {
      validate('RevisionChange', { ...override, via })
    }
    // Could not determine, or cleared: no text.
    validate('RevisionChange', { ...override, agent_value: null, operator_value: null })
    validate('RevisionChange', { ...override, agent_value: 'x'.repeat(512) })
  })

  test('refuse other fields, ways, pairs and over-long values', () => {
    assert.throws(() => validate('RevisionChange', { ...override, field: 'nos' }))
    assert.throws(() => validate('RevisionChange', { ...override, via: 'default' }))
    assert.throws(() => validate('RevisionChange', { ...override, pair: 'a'.repeat(63) }))
    assert.throws(() => validate('RevisionChange', { ...override, agent_value: 'x'.repeat(513) }))
    assert.throws(() => validate('RevisionChange', { ...override, operator_value: '' }))
    const { proposal_id: _proposal, ...unattributed } = override
    assert.throws(() => validate('RevisionChange', unattributed))
    assert.throws(() => validate('RevisionChange', { ...override, from: '500' }))
  })
})

describe('value changes', () => {
  test('name the lot, one of its four facts, the value now and its reference', () => {
    validate('RevisionChange', value)
    validate('SessionInboxItem', revision([value]))
    for (const field of ['quantity', 'packaging', 'date_code', 'condition']) {
      validate('RevisionChange', { ...value, field })
    }
    validate('RevisionChange', { ...value, to: null })
  })

  test('refuse the identity fields, a missing reference and the value read before', () => {
    assert.throws(() => validate('RevisionChange', { ...value, field: 'mpn' }))
    assert.throws(() => validate('RevisionChange', { ...value, field: 'manufacturer' }))
    const { ref: _ref, ...unreferenced } = value
    assert.throws(() => validate('RevisionChange', unreferenced))
    assert.throws(() => validate('RevisionChange', { ...value, ref: 'B'.repeat(64) }))
    assert.throws(() => validate('RevisionChange', { ...value, from: 'cut tape' }))
  })
})

describe('blocks_approval', () => {
  const ask = {
    schema_version: 'bench-intake-question/2',
    subject_id: id(10),
    reason: 'The reel’s SKU may no longer fit the quantity.',
    fields: ['research'],
    steps: [
      {
        id: 'sku',
        prompt: 'Should the reel’s SKU replace the cut-tape one?',
        assumption: 'Keeping the cut-tape SKU.',
        answer: { kind: 'text' },
      },
    ],
  }

  test('a `/7` question may block approval, and may say false, meaning it does not', () => {
    validate('SessionStageAskArgs', ask)
    validate('SessionStageAskArgs', { ...ask, blocks_approval: true })
    validate('SessionStageAskArgs', { ...ask, blocks_approval: false })
  })

  test('a `/2` question may not, and the mark is a boolean', () => {
    validate('SessionAskArgsV2', ask)
    assert.throws(() => validate('SessionAskArgsV2', { ...ask, blocks_approval: true }))
    assert.throws(() => validate('SessionAskArgsV2', { ...ask, blocks_approval: false }))
    assert.throws(() => validate('SessionStageAskArgs', { ...ask, blocks_approval: 'yes' }))
  })
})

describe('flag', () => {
  const raise = {
    kind: 'problem',
    lot_id: id(10),
    fields: ['research'],
    text: 'The chosen supplier SKU sells only in reels of 500.',
  }

  test('raises a suggestion or a problem about a lot, or withdraws a flag', () => {
    validate('SessionFlagArgs', raise)
    validate('SessionFlagArgs', { ...raise, kind: 'suggestion', fields: ['quantity', 'images'] })
    validate('SessionFlagArgs', { ...raise, text: 'x'.repeat(500) })
    validate('SessionFlagArgs', { withdraw: id(30) })
  })

  test('refuses long or blank text, no fields and other kinds', () => {
    assert.throws(() => validate('SessionFlagArgs', { ...raise, text: 'x'.repeat(501) }))
    assert.throws(() => validate('SessionFlagArgs', { ...raise, text: '' }))
    assert.throws(() => validate('SessionFlagArgs', { ...raise, text: ' \u200b ' }))
    assert.throws(() => validate('SessionFlagArgs', { ...raise, fields: [] }))
    assert.throws(() => validate('SessionFlagArgs', { ...raise, fields: ['part'] }))
    assert.throws(() => validate('SessionFlagArgs', { ...raise, kind: 'note' }))
    assert.throws(() => validate('SessionFlagArgs', { ...raise, lot_id: 'lot-a' }))
    assert.throws(() => validate('SessionFlagArgs', { withdraw: 'flag-1' }))
    assert.throws(() => validate('SessionFlagArgs', { ...raise, extra: true }))
  })

  test('its result is the flag as it stands', () => {
    const flag = { ...raise, id: id(30), state: 'open', created: true }
    validate('SessionToolResult', { ok: true, pending_inbox: 0, id: id(30), flag })
    for (const state of ['withdrawn', 'resolved']) {
      validate('SessionToolResult', {
        ok: true,
        pending_inbox: 0,
        flag: { ...flag, state, created: false },
      })
    }
    assert.throws(() =>
      validate('SessionToolResult', {
        ok: true,
        pending_inbox: 0,
        flag: { ...flag, state: 'gone' },
      }),
    )
    const { created: _created, ...unsaid } = flag
    assert.throws(() => validate('SessionToolResult', { ok: true, pending_inbox: 0, flag: unsaid }))
  })
})
