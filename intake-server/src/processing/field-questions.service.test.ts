import { assert, describe, test } from 'vitest'
import type {
  AgentDecisionSettingsDto,
  BatchMatchDto,
  QuestionFigureDto,
} from '@invimport/contracts'
import {
  AGENT_LOT,
  TEST_IDS,
  testId,
  captureLot,
  captureSnapshot,
  examineFacts,
  examineIdentity,
  processingJob,
  processingSnapshot,
} from '@invimport/contracts/testing'
import { MAX_FIELD_QUESTIONS_BYTES, SESSION_RESULT_BUDGET_BYTES } from './limits.ts'
import { RESULT_PROJECTION_BYTES, sealed } from './model.ts'
import { batchFieldQuestions, questionsOf } from './field-questions.service.ts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { PoolClient } from 'pg'
import { useSystemClock } from '#test/support/clocks.ts'
import { newRecordsRun } from '#test/support/effects-run.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'

const SETTINGS: AgentDecisionSettingsDto = {
  low_confidence: 'provisional',
  important_fields: ['quantity'],
}
const photo = { kind: 'media_version' as const, version_id: TEST_IDS.version }

/** A batch with one agent lot, whose one Examine record is `record`: Low at 50 by default. */
function lowBatch(lot: object = {}, figures?: QuestionFigureDto[], record?: object) {
  const capture = captureSnapshot({
    revision: '2',
    lots: [captureLot({ ...AGENT_LOT, revision: '2', estimated_quantity: '50', ...lot })],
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
    jobs: [
      processingJob({
        stage: 'examine',
        subject_id: null,
        state: 'ready',
        proposals: [
          {
            id: testId('4', 1),
            message_id: testId('4', 2),
            value: (record ?? facts) as typeof facts,
            currentness: { state: 'current' },
          },
        ],
      }),
    ],
  })
  const match: BatchMatchDto = {
    batch_id: capture.id,
    capture_revision: capture.revision,
    lots: [],
    questions: [],
  } as unknown as BatchMatchDto
  return { capture, processing, match }
}

useSystemClock()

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
      [`${testId('4', 1)}:quantity:1`, state('removed')],
      [`${testId('4', 1)}:quantity:2`, state('ready')],
    ])
    // The third figure has no stored row, so it is not shown either.
    const [question] = questionsOf(capture, processing, match, SETTINGS, states)
    // It keeps its place in the record, which the figure route serves it by.
    assert.deepEqual(question.figures, [
      {
        ...figure(2),
        ...state('ready'),
        // A 10 px region, enlarged as far as a view goes.
        sizes: [
          { size: 'thumb', width: 40, height: 40 },
          { size: 'view', width: 40, height: 40 },
        ],
        proposal_id: testId('4', 1),
        index: 2,
      },
    ])
    const [unread] = questionsOf(capture, processing, match, SETTINGS)
    assert.strictEqual(unread.figures, undefined)
  })

  test('no records within the result budget ask more than the read’s own limit holds', () => {
    const wide = '€'.repeat(500)
    const ask = (prompt: string) => ({ prompt, free_text: true })
    const low = (value: unknown, prompt: string, others: unknown[] = []): object => ({
      value,
      confidence: 'low',
      sources: [photo],
      question: ask(prompt),
      ...(others.length
        ? {
            alternatives: others.map((other) => ({
              value: other,
              confidence: 'low',
              sources: [photo],
            })),
          }
        : {}),
    })
    const facts = (prompt: string, others: boolean) =>
      examineFacts({
        quantity: { ...low('50', prompt, others ? ['6', '7', '8'] : []), basis: 'Seen.' },
        packaging: low({ kind: 'Reel', seal: 'sealed' }, prompt),
        date_code: low('2318', prompt, others ? ['2319', '2320', '2321'] : []),
        condition: low('new', prompt, others ? ['used'] : []),
      } as Parameters<typeof examineFacts>[0])
    const identity = (prompt: string, candidates: number, reason?: string) =>
      examineIdentity({
        candidates: Array.from({ length: candidates }, (_, index) => ({
          mpn: `A${index}`,
          manufacturer: `B${index}`,
          confidence: 'low',
          sources: [photo],
          ...(reason ? { reason } : {}),
        })),
        questions: { mpn: ask(prompt), manufacturer: ask(prompt) },
      })
    // The shapes that ask the most for the bytes they are charged: short records with every field
    // asked, prompts at their limit (a question shows its prompt twice) and many candidates.
    const shapes = {
      'short facts': [facts('?', false), 4],
      'facts with alternatives': [facts('?', true), 4],
      'facts with long prompts': [facts(wide, false), 4],
      'a short identity': [identity('?', 1), 2],
      'an identity with candidates': [identity('?', 8), 2],
      'an identity with reasons': [identity(wide, 8, wide.slice(0, 160)), 2],
    } as const
    for (const [name, [record, asks]] of Object.entries(shapes)) {
      const { capture, processing, match } = lowBatch({}, undefined, record)
      const questions = questionsOf(capture, processing, match, SETTINGS)
      assert.strictEqual(questions.length, asks, name)
      const charged = sealed(record).bytes.length + RESULT_PROJECTION_BYTES
      const perByte = Buffer.byteLength(JSON.stringify(questions)) / charged
      // Half the limit, so figures and the envelope have the other half.
      assert.isBelow(
        perByte * SESSION_RESULT_BUDGET_BYTES,
        MAX_FIELD_QUESTIONS_BYTES / 2,
        `${name} asks ${perByte.toFixed(2)} bytes for each charged`,
      )
    }
  })

  test('a batch whose Match state wasn’t read asks nothing, with no settings read', async () => {
    const { capture, processing } = lowBatch()
    const unused = {} as never
    assert.deepEqual(await batchFieldQuestions(unused, unused, capture, processing, undefined), [])
  })

  test('a lot asks nothing while a round has it, and asks again when that round ends without adding it', async () => {
    const run = await newRecordsRun(
      { makes: 'stock' },
      ([method, kind]) =>
        method === 'sendSupported' && kind === 'create_stock'
          ? caseNamed('stock_create_currency_unsupported').response
          : undefined,
      { routes: [{ match: 'processing_proposal_figure', reply: () => [] }] },
    )
    const { capture, processing, match } = lowBatch({
      contribution_key: run.plan.operations[0]!.contributionKey,
    })
    const binding = { ...FAKE_BINDING, targetId: run.plan.targetId }
    const asked = async () => {
      const client = run.client as unknown as PoolClient
      const read = await batchFieldQuestions(client, binding, capture, processing, match, SETTINGS)
      return read.map((question) => question.field)
    }

    assert.deepEqual(await asked(), [])
    await run.apply()
    run.tables.executor_guard![0]!.active_run = null
    assert.deepEqual(await asked(), ['quantity'])
  })

  test('only a batch that asks looks for its lots’ approvals, and an unapproved lot still asks', async () => {
    const asksIn = async (lot: object) => {
      const { capture, processing, match } = lowBatch(lot)
      const { pool, queries } = fakePool([{ match: '', reply: () => [] }])
      const asked = await batchFieldQuestions(
        pool,
        FAKE_BINDING,
        capture,
        processing,
        match,
        SETTINGS,
      )
      return {
        asked: asked.map((question) => question.field),
        looked: queries.some(({ text }) => text.includes('executor_operation')),
      }
    }

    assert.deepEqual(await asksIn({}), { asked: ['quantity'], looked: true })
    assert.deepEqual(await asksIn({ retired: true }), { asked: [], looked: false })
  })
})
