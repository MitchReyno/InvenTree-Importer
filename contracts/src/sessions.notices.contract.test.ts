import { assert, describe, test } from 'vitest'
import { validate } from './index.ts'
import { RevisionChange, RevisionChangeKind } from './sessions.ts'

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

  test('Review reads an open flag with its stage, and resolves one with or without a reason', () => {
    const shown = { ...raise, id: id(30), stage: 'research', raised_at: '2026-12-24T01:02:03.004Z' }
    validate('LotFlags', { batch_id: id(1), flags: [shown] })
    assert.throws(() =>
      validate('LotFlags', { batch_id: id(1), flags: [{ ...shown, state: 'open' }] }),
    )
    validate('FlagResolution', {})
    validate('FlagResolution', { reason: 'Counted by hand.' })
    for (const reason of ['', ' ', 'x'.repeat(501)]) {
      assert.throws(() => validate('FlagResolution', { reason }))
    }
    validate('FlagResolutionReceipt', { flag_id: id(30), state: 'resolved' })
    assert.throws(() => validate('FlagResolutionReceipt', { flag_id: id(30), state: 'open' }))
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

describe('a history entry’s revision', () => {
  const kinds = RevisionChange.anyOf.map((change) => change.properties.kind.const)

  const activity = (details: object) => ({
    entries: [
      {
        job_id: id(1),
        stage: 'research',
        subject_id: id(10),
        agent_note: null,
        entry: {
          id: 'inbox:3',
          at: '2026-12-22T01:02:05.000Z',
          who: 'app',
          read: true,
          summary: 'Revision: Match settled the lot.',
          links: [],
          details: {
            kind: 'revision',
            fields: ['identity'],
            reason: 'Match settled the lot.',
            revision_source: { kind: 'match' },
            change_kinds: kinds,
            ...details,
          },
        },
      },
    ],
    stream_cursor: { stream_id: id(20), sequence: '4' },
  })

  test('can name every kind of change a notice carries, each once', () => {
    assert.deepEqual(
      RevisionChangeKind.anyOf.map((kind) => kind.const),
      kinds,
    )
    validate('BatchActivity', activity({}))
    assert.throws(() => validate('BatchActivity', activity({ change_kinds: ['match', 'match'] })))
    assert.throws(() => validate('BatchActivity', activity({ change_kinds: ['guess'] })))
  })
})
