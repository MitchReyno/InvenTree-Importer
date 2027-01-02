import { assert, test } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  batchContextFromIntent,
  effectiveSettingsIntent,
  emptySettingsIntent,
  validate,
  type CaptureSnapshotDto,
} from './index.ts'
import { EMPTY_CAPTURE } from './testing/index.ts'

const captured = JSON.parse(
  readFileSync(new URL('../tests/fixtures/capture-snapshot.json', import.meta.url), 'utf8'),
) as CaptureSnapshotDto

const supplierRef = {
  observation_id: '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e20',
  target_context_id: '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03',
  model: 'company',
  pk: '9007199254740993',
} as const
const draftId = '7d1c3e9a-8b2f-4c6d-9e0a-1b2c3d4e5f60'
const intent = {
  supplier: { absent: false, selection: { mode: 'draft', draft_id: draftId } },
  order: {
    reference: { mode: 'manual', value: 'PO-0042 ' },
    purchase_date: { mode: 'auto' },
  },
  shared_tags: { manual: ['incoming'], auto: true },
}
const companyDraft = {
  draft_id: draftId,
  kind: 'company',
  value: { name: 'New Supplier Pty', description: '', also_manufacturer: true, logo: null },
}
const batchSettings = {
  expected_revision: '9007199254740995',
  change: {
    kind: 'batch_settings',
    settings: {
      title: { base: 'Inspection batch', value: 'Reel intake' },
      supplier: {
        base: { absent: false, selection: { mode: 'unset' } },
        value: intent.supplier,
      },
      order_number: { base: { mode: 'auto' }, value: intent.order.reference },
      auto_tags: { base: false, value: true },
      batch_note: { base: null, value: 'Line one\nLine two' },
    },
    drafts: [{ ...companyDraft, base: null }],
  },
}

test('a batch with no saved intent reads as the empty one, whatever its context holds', () => {
  validate('CaptureSnapshot', captured)
  assert.isNull(captured.settings_intent)
  assert.isNotEmpty(captured.context)
  assert.deepEqual(effectiveSettingsIntent(captured), emptySettingsIntent())
  validate('CaptureSettingsIntent', emptySettingsIntent())
  assert.deepEqual(batchContextFromIntent(emptySettingsIntent()), {
    supplier: { mode: 'unset' },
    purchase_date: { mode: 'unset' },
    tags: { mode: 'unset' },
  })
})

test('the derived batch context keeps Processing inputs for every intent choice', () => {
  validate('CaptureSettingsIntent', intent)
  assert.deepEqual(batchContextFromIntent(intent as never), {
    supplier: { mode: 'unknown' },
    purchase_date: { mode: 'unset' },
    tags: { mode: 'set', value: ['incoming'] },
  })
  const absent = {
    ...intent,
    supplier: { absent: true, selection: { mode: 'existing', reference: supplierRef } },
    order: { reference: { mode: 'none' }, purchase_date: { mode: 'manual', value: '2026-11-03' } },
    shared_tags: { manual: [], auto: false },
  }
  assert.deepEqual(batchContextFromIntent(absent as never), {
    supplier: { mode: 'clear' },
    purchase_date: { mode: 'set', value: '2026-11-03' },
    tags: { mode: 'unset' },
  })
  const existing = { ...absent, supplier: { ...absent.supplier, absent: false } }
  assert.deepEqual(batchContextFromIntent(existing as never).supplier, {
    mode: 'set',
    value: supplierRef,
  })
})

test('batch settings take any of the settings, over none or a saved record, as exact text', () => {
  validate('CaptureEdit', batchSettings)
  validate('CaptureEdit', {
    ...batchSettings,
    change: { kind: 'batch_settings', settings: {}, drafts: [] },
  })
  const drawer = {
    name: 'Incoming inspection drawer',
    description: 'Top shelf',
    parent: {
      observation_id: '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e21',
      target_context_id: '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03',
      model: 'location',
      pk: '9007199254740994',
    },
  }
  validate('CaptureEdit', {
    ...batchSettings,
    change: {
      kind: 'batch_settings',
      settings: {
        default_location: { base: { mode: 'unset' }, value: { mode: 'draft', draft_id: draftId } },
      },
      drafts: [
        { draft_id: draftId, kind: 'location', base: drawer, value: { ...drawer, parent: null } },
        { ...companyDraft, base: companyDraft.value, value: null },
      ],
    },
  })
})

test('batch settings refuse other fields, a value without what it replaces and malformed drafts', () => {
  const { change: valid } = batchSettings
  const setting = (name: string, value: unknown, base: unknown = value) => ({
    ...valid,
    settings: { ...valid.settings, [name]: { base, value } },
  })
  const draft = (fields: object) => ({
    ...valid,
    drafts: [{ ...companyDraft, base: null, ...fields }],
  })
  const company = (fields: object) => draft({ value: { ...companyDraft.value, ...fields } })
  const invalid = [
    { ...valid, quantity: { mode: 'set', value: '1' } },
    { ...valid, title: 'Reel intake' },
    setting('create_purchase_order', true),
    { ...valid, settings: { title: { value: 'Reel intake' } } },
    { ...valid, settings: { title: 'Reel intake' } },
    setting('default_location', { mode: 'inherit' }, { mode: 'unset' }),
    setting('batch_note', '', null),
    setting('batch_note', 'x'.repeat(8193), null),
    setting('order_number', { mode: 'manual', value: '' }, { mode: 'auto' }),
    setting('order_number', { mode: 'manual', value: 'x'.repeat(129) }, { mode: 'auto' }),
    setting('purchase_date', { mode: 'manual', value: '2026-11-3' }, { mode: 'auto' }),
    setting('auto_tags', 'yes', false),
    setting(
      'supplier',
      {
        absent: false,
        selection: { mode: 'existing', reference: { ...supplierRef, model: 'location' } },
      },
      { absent: false, selection: { mode: 'unset' } },
    ),
    draft({ base: undefined }),
    draft({ base: { name: 'Drawer', description: '', parent: null } }),
    company({ parent: null }),
    company({ name: '' }),
    company({ description: 'x'.repeat(251) }),
    {
      ...valid,
      drafts: Array.from({ length: 17 }, (_, index) => ({
        ...companyDraft,
        base: null,
        draft_id: `7d1c3e9a-8b2f-4c6d-9e0a-1b2c3d4e5f${String(index).padStart(2, '0')}`,
      })),
    },
  ]
  for (const change of invalid) {
    assert.throws(() => validate('CaptureEdit', { expected_revision: '1', change }))
  }
})

test('a snapshot carries saved intent, current notes and drafts, and is refused without them', () => {
  const actor = captured.actor_id
  validate('CaptureSnapshot', {
    ...captured,
    settings_intent: {
      version: '9007199254740996',
      value: intent,
      default_location_draft: null,
      actor_id: actor,
      created_at: '2026-11-04T00:00:00.000Z',
    },
    setting_notes: [
      {
        scope: 'batch',
        version: '9007199254740996',
        text: null,
        actor_id: actor,
        created_at: '2026-11-04T00:00:00.000Z',
      },
    ],
    reference_drafts: [
      {
        ...companyDraft,
        version: '9007199254740996',
        actor_id: actor,
        created_at: '2026-11-04T00:00:00.000Z',
      },
    ],
  })
  for (const field of Object.keys(EMPTY_CAPTURE)) {
    const { [field as keyof CaptureSnapshotDto]: _left, ...without } = captured
    assert.throws(() => validate('CaptureSnapshot', without), undefined, undefined, field)
  }
})
