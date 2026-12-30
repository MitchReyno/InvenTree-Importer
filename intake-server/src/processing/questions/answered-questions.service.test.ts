import type { ProcessingJobDto, ProcessingQuestionDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { answeredQuestionFacts } from './answered-questions.service.ts'

const [BATCH, JOB, LOT] = [testId('b', 1), testId('2', 1), testId('1', 1)]
const [ANSWERED, OPEN, REPLACED, CLOSED] = [1, 2, 3, 4].map((n) => testId('5', n)) as [
  string,
  string,
  string,
  string,
]
const ANSWER = testId('4', 1)
const AT = new Date('2026-01-01T00:00:00.000Z')
const config = {} as ProcessingConfig

const question = (id: string, state: 'open' | 'answered' | 'superseded') =>
  ({
    id,
    job_id: JOB,
    attempt_id: testId('a', 1),
    input_sha256: 'a'.repeat(64),
    revision: '2',
    state,
    subject_id: null,
    schema_version: 'bench-intake-question/2',
    fields: ['quantity'],
    reason: 'Two packets.',
    steps: [{ id: 'left', prompt: 'How many?', assumption: '380.', answer: { kind: 'number' } }],
  }) as ProcessingQuestionDto

/** The facts of a lot's four questions, one of them answered with a count of 186. */
async function facts({ acked = '10' as string | null, history = true, delivered = true } = {}) {
  const bytes = Buffer.from(
    canonicalRecord({
      question_id: ANSWERED,
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: '3',
      attempt_id: testId('a', 1),
      input_sha256: 'a'.repeat(64),
      steps: [{ step_id: 'left', value: { kind: 'number', value: '186', basis: 'counted' } }],
    }),
  )
  const answer = { id: ANSWER, value_bytes: bytes, created_at: AT }
  const { pool } = fakePool([
    // `selectAnswersOfJobs`: the replaced question was answered before it was
    {
      match: 'FROM public.processing_answer a',
      reply: () => [ANSWERED, REPLACED].map((question_id) => ({ ...answer, question_id })),
    },
    // `selectQuestionReplacements`
    {
      match: 'FROM public.processing_question_replacement',
      reply: () => [{ question_id: REPLACED, replaced_by: ANSWERED }],
    },
    {
      // `selectQuestionClosures`
      match: 'FROM public.processing_question_closure',
      reply: () => [{ question_id: CLOSED, reason: 'redundant', note: null, created_at: AT }],
    },
    // `selectAnswerDeliveries`
    {
      match: 'FROM public.agent_session_inbox i',
      reply: () =>
        delivered
          ? [{ question_id: ANSWERED, seq: '10', acked_seq: acked, acked_at: acked && AT }]
          : [],
    },
    // `selectJobsWithSessionHistory`
    { match: 'processing_job', reply: () => (history ? [{ id: JOB }] : []) },
  ])
  const questions = [
    question(ANSWERED, 'answered'),
    question(OPEN, 'open'),
    question(REPLACED, 'superseded'),
    question(CLOSED, 'superseded'),
  ]
  const jobs = [{ id: JOB, subject_id: LOT, questions }] as unknown as ProcessingJobDto[]
  const budgeted = await answeredQuestionFacts(await pool.connect(), config, BATCH, jobs)
  return { budgeted, questions }
}

describe('answered-questions.service', () => {
  test('only an answered question has its answer, with what it changed on the lot', async () => {
    const { budgeted, questions } = await facts()

    assert.lengthOf(budgeted, 1)
    const [{ question: found, full, compact, answeredAt }] = budgeted as [(typeof budgeted)[0]]
    assert.strictEqual(found, questions[0])
    assert.strictEqual(answeredAt, AT.toISOString())
    assert.deepInclude(full, {
      answer_id: ANSWER,
      effects: [{ kind: 'quantity', lot_id: LOT, value: '186', basis: 'counted' }],
    })
    assert.deepInclude(compact, { values_omitted: true })
  })

  test('every question says whether its job has a history, what replaced it and how its session closed it', async () => {
    const marks = async (history: boolean) =>
      (await facts({ history })).questions.map((found) => [
        found.session_history,
        found.replaced_by,
        found.closure,
      ])

    assert.deepEqual(await marks(true), [
      [true, undefined, undefined],
      [true, undefined, undefined],
      [true, ANSWERED, undefined],
      [true, undefined, { reason: 'redundant', note: null, closed_at: AT.toISOString() }],
    ])
    assert.deepEqual(
      (await marks(false)).map(([history]) => history),
      [false, false, false, false],
    )
  })

  test('an answer is read once its session’s cursor has passed it', async () => {
    const delivery = async (setup: Parameters<typeof facts>[0]) =>
      (await facts(setup)).budgeted[0]!.full!.delivery

    assert.deepEqual(await delivery({ acked: '10' }), { state: 'read', read_at: AT.toISOString() })
    assert.deepEqual(await delivery({ acked: '9' }), { state: 'waiting', read_at: null })
    assert.deepEqual(await delivery({ acked: null }), { state: 'waiting', read_at: null })
    assert.isUndefined(await delivery({ delivered: false }))
  })
})
