import { assert, describe, test } from 'vitest'
import type {
  AgentDecisionSettingsDto,
  BatchMatchDto,
  QuestionFigureDto,
} from '@invimport/contracts'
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
function lowBatch(lot: object = {}, figures?: QuestionFigureDto[]) {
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
      question: { prompt: 'How many?', free_text: true, ...(figures ? { figures } : {}) },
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

  test('a question shows each stored figure with its render state, leaving out a removed photo’s', () => {
    const figure = (page: number) => ({
      source: {
        kind: 'evidence_page' as const,
        evidence_id: TEST_IDS.evidence,
        version_id: TEST_IDS.version,
        page,
      },
      view: {
        region: { x: 0, y: 0, width: 10, height: 10 },
        quarter_turns: 0 as const,
        straighten_millidegrees: 0,
      },
      caption: `Page ${page}`,
      why: 'Count from it.',
    })
    const { capture, processing, match } = lowBatch({}, [figure(1), figure(2), figure(3)])
    const state = (shown: 'ready' | 'removed') => ({
      state: shown,
      document: true,
      page_width: 100,
      page_height: 200,
    })
    const states = new Map([
      [`${testId('4', 1)}:quantity:1`, state('ready')],
      [`${testId('4', 1)}:quantity:2`, state('removed')],
    ])
    // The third figure has no stored row, so it is not shown either.
    const [question] = questionsOf(capture, processing, match, SETTINGS, states)
    assert.deepEqual(question.figures, [{ ...figure(1), ...state('ready') }])
    const [unread] = questionsOf(capture, processing, match, SETTINGS)
    assert.strictEqual(unread.figures, undefined)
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
