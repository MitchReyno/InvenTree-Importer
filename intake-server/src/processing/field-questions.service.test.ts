import { assert, describe, test } from 'vitest'
import type { AgentDecisionSettingsDto, BatchMatchDto } from '@invimport/contracts'
import {
  TEST_IDS,
  testId,
  captureLot,
  captureSnapshot,
  examineFacts,
  processingJob,
  processingSnapshot,
} from '@invimport/contracts/testing'
import { questionsOf, withFieldQuestions } from './field-questions.service.ts'

const SETTINGS: AgentDecisionSettingsDto = {
  low_confidence: 'provisional',
  important_fields: ['quantity'],
}
const photo = { kind: 'media_version' as const, version_id: TEST_IDS.version }

/** A `/7` batch whose one agent lot Examine counted at 50, Low, with question material. */
function lowBatch(lot: object = {}) {
  const capture = captureSnapshot({
    revision: '2',
    lots: [captureLot({ origin: 'agent', revision: '2', estimated_quantity: '50', ...lot })],
  })
  const facts = examineFacts({
    quantity: {
      value: '50',
      basis: 'Estimated from the bag.',
      confidence: 'low',
      sources: [photo],
      question: { prompt: 'How many?', free_text: true },
    },
  })
  const processing = processingSnapshot(capture, {
    pipeline: 'match',
    jobs: [
      processingJob({
        stage: 'examine',
        subject_id: null,
        state: 'ready',
        proposals: [
          {
            id: testId('4', 1),
            message_id: testId('4', 2),
            value: facts,
            currentness: { state: 'current' },
          },
        ],
      }),
    ],
  })
  const match: BatchMatchDto = {
    batch_id: capture.id,
    capture_revision: capture.revision,
    pipeline: 'match',
    lots: [],
    questions: [],
  } as unknown as BatchMatchDto
  return { capture, processing, match }
}

describe('field questions service', () => {
  test('each active lot’s asked fields have a question; a retired lot has none', () => {
    const { capture, processing, match } = lowBatch()
    const questions = questionsOf(capture, processing, match, SETTINGS)
    assert.deepEqual(
      questions.map((question) => [question.lot_id, question.field]),
      [[TEST_IDS.lot, 'quantity']],
    )
    const retired = lowBatch({ retired: true })
    assert.deepEqual(questionsOf(retired.capture, retired.processing, retired.match, SETTINGS), [])
  })

  test('a batch without Match’s pipeline is read as it is, with no settings read', async () => {
    const { capture, processing } = lowBatch()
    const earlier = { ...processing, pipeline: undefined }
    const unused = {} as never
    assert.strictEqual(
      await withFieldQuestions(unused, unused, capture, earlier, undefined),
      earlier,
    )
  })
})
