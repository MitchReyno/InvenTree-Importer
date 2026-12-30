import { emptySettingsIntent } from '@invimport/contracts'
import { captureSnapshot, TEST_IDS } from '@invimport/contracts/testing'
import { automationIntentNotes } from '#/capture/context-input.ts'

/** The note an input of this batch is sealed with when Auto tags is on. */
export function autoTagsNote(batchId: string) {
  const [note] = automationIntentNotes(
    captureSnapshot({
      id: batchId,
      settings_intent: {
        value: { ...emptySettingsIntent(), shared_tags: { manual: [], auto: true } },
        default_location_draft: null,
        version: '1',
        actor_id: TEST_IDS.actor,
        created_at: '2026-12-01T00:00:00.000Z',
      },
    }),
  )
  return note!
}
