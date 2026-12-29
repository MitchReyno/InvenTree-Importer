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
const batchSettings = {
  expected_revision: '9007199254740995',
  change: {
    kind: 'batch_settings',
    title: 'Reel intake',
    default_location: { mode: 'unset' },
    intent,
    notes: { batch: 'Line one\nLine two', order: null },
    drafts: [
      {
        draft_id: draftId,
        kind: 'company',
        value: {
          name: 'New Supplier Pty',
          description: '',
          also_manufacturer: true,
          logo: null,
        },
      },
    ],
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

test('complete batch settings accept new intent and retain exact manual text', () => {
  validate('CaptureEdit', batchSettings)
  validate('CaptureEdit', {
    ...batchSettings,
    change: {
      ...batchSettings.change,
      default_location: { mode: 'draft', draft_id: draftId },
      drafts: [
        {
          draft_id: draftId,
          kind: 'location',
          value: {
            name: 'Incoming inspection drawer',
            description: 'Top shelf',
            parent: {
              observation_id: '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e21',
              target_context_id: '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03',
              model: 'location',
              pk: '9007199254740994',
            },
          },
        },
      ],
    },
  })
})

test('batch settings refuse quantity mode, PO intent and malformed or cross-kind drafts', () => {
  const company = batchSettings.change.drafts[0]
  const invalid = [
    { ...batchSettings.change, quantity: { mode: 'set', value: '1' } },
    { ...batchSettings.change, create_purchase_order: true },
    { ...batchSettings.change, default_location: { mode: 'inherit' } },
    { ...batchSettings.change, notes: { batch: '', order: null } },
    { ...batchSettings.change, notes: { batch: 'x'.repeat(8193), order: null } },
    {
      ...batchSettings.change,
      intent: { ...intent, order: { ...intent.order, reference: { mode: 'manual', value: '' } } },
    },
    {
      ...batchSettings.change,
      intent: {
        ...intent,
        order: { ...intent.order, reference: { mode: 'manual', value: 'x'.repeat(129) } },
      },
    },
    {
      ...batchSettings.change,
      intent: {
        ...intent,
        order: { ...intent.order, purchase_date: { mode: 'manual', value: '2026-11-3' } },
      },
    },
    { ...batchSettings.change, intent: { ...intent, shared_tags: { manual: [], auto: 'yes' } } },
    {
      ...batchSettings.change,
      intent: {
        ...intent,
        supplier: {
          absent: false,
          selection: { mode: 'existing', reference: { ...supplierRef, model: 'location' } },
        },
      },
    },
    {
      ...batchSettings.change,
      drafts: [{ ...company, value: { ...company.value, parent: null } }],
    },
    {
      ...batchSettings.change,
      drafts: [{ ...company, value: { ...company.value, name: '' } }],
    },
    {
      ...batchSettings.change,
      drafts: [{ ...company, value: { ...company.value, description: 'x'.repeat(251) } }],
    },
    {
      ...batchSettings.change,
      drafts: Array.from({ length: 17 }, (_, index) => ({
        ...company,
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
        ...batchSettings.change.drafts[0],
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
