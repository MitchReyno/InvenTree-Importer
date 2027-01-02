import { assert, test } from 'vitest'
import { emptySettingsIntent } from '../capture-intent.ts'
import { captureSnapshot, settingsSave, testId, TEST_IDS } from './index.ts'

const UNSET = { mode: 'unset' }
const shelf = testId('d', 1)
const saved = { version: '2', actor_id: TEST_IDS.actor, created_at: '2026-11-02T00:00:00.000Z' }

test('a save of an untouched batch sends no setting', () => {
  assert.deepEqual(settingsSave(captureSnapshot({ title: 'Reels' })), {
    kind: 'batch_settings',
    settings: {},
    drafts: [],
  })
})

test('a save sends the overrides alone, each over what the batch holds', () => {
  const draft = {
    draft_id: shelf,
    kind: 'location' as const,
    value: { name: 'Shelf', description: '', parent: null },
  }
  const chosen = { mode: 'draft', draft_id: shelf }
  const intent = { ...emptySettingsIntent(), shared_tags: { manual: ['reel'], auto: true } }
  const batch = captureSnapshot({
    settings_intent: { ...saved, value: intent, default_location_draft: shelf },
    setting_notes: [{ ...saved, scope: 'order', text: 'Fragile' }],
    reference_drafts: [{ ...draft, ...saved }],
    stock: { defaults: { currency: { mode: 'set', value: 'AUD' } }, lots: [] },
  })

  assert.deepEqual(
    settingsSave(batch, {
      title: 'Moved',
      notes: { batch: null, order: null },
      intent: { ...intent, shared_tags: { manual: [], auto: true } },
      drafts: [{ ...draft, value: { ...draft.value, name: 'Drawer' } }],
      stock: { batch: { mode: 'set', value: 'B1' } },
    }),
    {
      kind: 'batch_settings',
      settings: {
        title: { base: 'Test batch', value: 'Moved' },
        // Unchanged, and named because its new record is part of it.
        default_location: { base: chosen, value: chosen },
        shared_tags: { base: ['reel'], value: [] },
        order_note: { base: 'Fragile', value: null },
      },
      drafts: [{ ...draft, base: draft.value, value: { ...draft.value, name: 'Drawer' } }],
      stock_defaults: {
        batch: { mode: 'set', value: 'B1' },
        tags: UNSET,
        packaging: UNSET,
        currency: { mode: 'set', value: 'AUD' },
        base: {
          batch: UNSET,
          tags: UNSET,
          packaging: UNSET,
          currency: { mode: 'set', value: 'AUD' },
        },
      },
    } as never,
  )
})

test('a save the contract refuses throws', () => {
  assert.throws(() => settingsSave(captureSnapshot(), { title: '' }), 'CaptureBatchSettingsChange')
})
