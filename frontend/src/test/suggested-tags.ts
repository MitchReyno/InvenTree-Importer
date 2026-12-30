import {
  DEFAULT_DECISION_SETTINGS,
  emptySettingsIntent,
  projectRecords,
  sha256Hex,
  validate,
} from '@invimport/contracts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  processingJob,
  processingSnapshot,
  TEST_IDS,
  testId,
} from '@invimport/contracts/testing'

const PART = testId('4', 1)

const note = {
  kind: 'note',
  note_id: TEST_IDS.note,
  text_sha256: sha256Hex(captureNote().text),
} as const

/** A batch with Auto tags on and one new Part, which holds these tags. */
export function taggedCapture(held: string[]) {
  const at = '2026-12-01T00:00:00.000Z'

  const category = {
    observation_id: testId('6', 1),
    target_context_id: TEST_IDS.targetContext,
    model: 'category',
    pk: '81',
  } as const

  const spec = {
    name: 'Crystal',
    category,
    parameters: [],
    manufacturer: null,
    supplier: null,
    tags: held,
  }

  return captureSnapshot({
    revision: '9',
    parts: [{ id: PART, label: 'Crystal', revision: '2', choice: { mode: 'create', spec } }],
    lots: [captureLot({ revision: '2', part_subject_id: PART })],
    observations: [
      {
        id: category.observation_id,
        target_context_id: category.target_context_id,
        model: 'category',
        pk: category.pk,
        label: 'Crystals',
        observed_at: at,
        mapping: { kind: 'category' },
      },
    ],
    settings_intent: {
      value: { ...emptySettingsIntent(), shared_tags: { manual: [], auto: true } },
      default_location_draft: null,
      version: '1',
      actor_id: TEST_IDS.actor,
      created_at: at,
    },
  })
}

/** Its Part's record once Research suggested these tags, the first of which InvenTree has. */
export function taggedRecord(held: string[], suggested: string[]) {
  const capture = taggedCapture(held)

  const job = processingJob({
    state: 'ready',
    can_cancel: false,
    proposals: [
      {
        id: testId('9', 1),
        message_id: testId('a', 1),
        value: {
          schema_version: 'research/1',
          subject_id: TEST_IDS.lot,
          summary: 'A 16 MHz crystal.',
          sources: [note],
          relies_on: { fields: ['research'], sources: [note] },
          name: { text: 'Crystal, 16 MHz', sources: [note], confidence: 'high' },
          tags: suggested.map((name) => ({ name, sources: [note], confidence: 'medium' })),
        },
        tag_checks: suggested.map((_, at) => (at === 0 ? 'name_exists' : 'checked')),
        currentness: { state: 'current' },
      },
    ],
  })

  const read = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: processingSnapshot(capture, { jobs: [job] }),
    lotGroups: null,
    stageEffects: true,
  })
  validate('BatchRecords', read)

  return read.records.find(({ key }) => key === `part:${PART}`)!
}
