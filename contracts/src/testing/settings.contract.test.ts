import { assert, test } from 'vitest'
import { emptySettingsIntent } from '../capture-intent.ts'
import { captureSnapshot, settingsSave, testId, TEST_IDS } from './index.ts'

const UNSET = { mode: 'unset' }
const shelf = testId('d', 1)
const saved = { version: '2', actor_id: TEST_IDS.actor, created_at: '2026-11-02T00:00:00.000Z' }

test('a save of an untouched batch sends its title and empty settings', () => {
  assert.deepEqual(settingsSave(captureSnapshot({ title: 'Reels' })), {
    kind: 'batch_settings',
    title: 'Reels',
    default_location: { mode: 'unset' },
    intent: emptySettingsIntent(),
    notes: { batch: null, order: null },
    drafts: [],
  })
})

test('a save sends what the batch holds, with the overrides in place', () => {
  const draft = {
    draft_id: shelf,
    kind: 'location' as const,
    value: { name: 'Shelf', description: '', parent: null },
  }
  const intent = { ...emptySettingsIntent(), shared_tags: { manual: ['reel'], auto: true } }
  const batch = captureSnapshot({
    settings_intent: { ...saved, value: intent, default_location_draft: shelf },
    setting_notes: [{ ...saved, scope: 'order', text: 'Fragile' }],
    reference_drafts: [{ ...draft, ...saved }],
    stock: { defaults: { currency: { mode: 'set', value: 'AUD' } }, lots: [] },
  })

  assert.deepEqual(
    settingsSave(batch, { title: 'Moved', stock: { batch: { mode: 'set', value: 'B1' } } }),
    {
      kind: 'batch_settings',
      title: 'Moved',
      default_location: { mode: 'draft', draft_id: shelf },
      intent,
      notes: { batch: null, order: 'Fragile' },
      drafts: [draft],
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
