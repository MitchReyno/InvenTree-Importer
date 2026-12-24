import type { PoolClient } from 'pg'
import type { SessionAskArgsV2Dto } from '@invimport/contracts'
import { captureSnapshot, TEST_IDS, testId } from '@invimport/contracts/testing'
import { assert, beforeEach, describe, test, vi } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type { StoredAnswer, StoredQuestion } from '#/processing/brief/brief.service.ts'
import type { lotFieldState } from '#/processing/field-questions.service.ts'
import { coveringQuestion, fieldAskedTwice, questionSubject } from './question-dedupe.service.ts'

type FieldState = Awaited<ReturnType<typeof lotFieldState>>

// The batch's stored questions and fields; `handlers.service.asks.integration.test.ts` reads real ones.
const stored = vi.hoisted(() => ({
  questions: [] as StoredQuestion[],
  answers: new Map<string, StoredAnswer>(),
  covered: [] as { id: string; evidence: string[]; conflict: string | null }[],
  fields: undefined as unknown,
}))
vi.mock('#/processing/brief/brief.service.ts', async (original) => ({
  ...(await original<object>()),
  readQuestions: async () => stored.questions,
  readAnswers: async () => stored.answers,
}))
vi.mock('#/processing/reads.service.ts', async (original) => ({
  ...(await original<object>()),
  questionEvidence: async () => ({ rows: stored.covered }),
}))
vi.mock('#/processing/field-questions.service.ts', async (original) => ({
  ...(await original<object>()),
  lotFieldState: async () => stored.fields,
}))

describe('asking the operator only once', () => {
  const [FIRST, SECOND] = [testId('5', 1), testId('5', 2)]
  const [SEEN, UNSEEN] = [testId('7', 1), testId('7', 2)]
  const LOT = TEST_IDS.lot
  const snapshot = captureSnapshot()
  const [client, config] = [{} as PoolClient, {} as ProcessingConfig]

  const question = (id: string, more: Partial<StoredQuestion> = {}): StoredQuestion => ({
    id,
    jobId: TEST_IDS.job,
    subjectId: LOT,
    fields: ['quantity'],
    state: 'open',
    view: {
      title: 'How many are there?',
      reason: 'The label is torn.',
      steps: [{ id: 'count', prompt: 'How many?', assumption: 'Ten.', answer: { kind: 'number' } }],
    },
    ...more,
  })

  const ask = (more: Partial<SessionAskArgsV2Dto> = {}): SessionAskArgsV2Dto => ({
    schema_version: 'bench-intake-question/2',
    subject_id: LOT,
    reason: 'The label is torn.',
    fields: ['quantity'],
    steps: [{ id: 'count', prompt: 'How many?', assumption: 'Ten.', answer: { kind: 'number' } }],
    ...more,
  })

  const basis = (versions: string[] = [], conflict: string | null = null) => ({
    evidence: versions.map((version_id) => ({ evidence_id: testId('8', 1), version_id })),
    conflict,
  })

  beforeEach(() => {
    stored.questions = [question(FIRST)]
    stored.answers = new Map()
    stored.covered = [{ id: FIRST, evidence: [SEEN], conflict: 'Label says 10' }]
    stored.fields = { given: { identity: false, quantity: false }, fields: [], asked: [] }
  })

  describe('against the batch’s questions', () => {
    const covering = async (asked = ask(), rests = basis()) =>
      (await coveringQuestion(client, config, snapshot, asked, rests))?.question.question_id

    test('an ask with nothing new repeats the question already asked', async () => {
      assert.strictEqual(await covering(), FIRST)
      assert.strictEqual(await covering(ask(), basis([SEEN])), FIRST)
    })

    test('new evidence or a new conflict makes it a new question', async () => {
      assert.isUndefined(await covering(ask(), basis([SEEN, UNSEEN])))
      assert.isUndefined(await covering(ask(), basis([], 'Label says 12')))
    })

    test('a conflict is the same whatever its case and spacing', async () => {
      assert.strictEqual(await covering(ask(), basis([], ' label  SAYS 10 ')), FIRST)
    })

    test('another lot, another field or a superseded question isn’t a repeat', async () => {
      assert.isUndefined(await covering(ask({ subject_id: testId('9', 1) })))
      assert.isUndefined(await covering(ask({ fields: ['research'] })))
      stored.questions = [question(FIRST, { state: 'superseded' })]
      assert.isUndefined(await covering())
    })

    test('the newest question it repeats is given, with its answer', async () => {
      stored.questions = [question(FIRST), question(SECOND, { state: 'answered' })]
      stored.answers.set(SECOND, {
        questionId: SECOND,
        answerId: testId('6', 1),
        actorId: testId('1', 1),
        answeredAt: '2026-11-06T09:00:00.000Z',
        steps: [{ step_id: 'count', prompt: 'How many?', value: '12' }],
      })
      const found = await coveringQuestion(client, config, snapshot, ask(), basis())
      assert.strictEqual(found?.question.question_id, SECOND)
      assert.strictEqual(found?.answer?.answer_id, testId('6', 1))
    })

    test('an older question that covers the ask counts where the newest doesn’t', async () => {
      stored.questions = [question(FIRST), question(SECOND)]
      assert.strictEqual(await covering(ask(), basis([SEEN])), FIRST)
    })

    test('a question’s lot is found by its id', async () => {
      assert.strictEqual(await questionSubject(client, config, snapshot, FIRST), LOT)
      assert.isNull(await questionSubject(client, config, snapshot, SECOND))
    })
  })

  describe('against the lot’s own fields', () => {
    const twice = (asked = ask(), rests = basis()) =>
      fieldAskedTwice(client, config, snapshot, asked, rests)

    /** One of the lot's fields asked about, showing one photo. */
    const asking = (given: Partial<FieldState['given']> = {}, name = 'quantity') => {
      const shown = { field: name, question: { figures: [{ source: { version_id: SEEN } }] } }
      stored.fields = {
        given: { identity: false, quantity: false, ...given },
        fields: [shown],
        asked: [{ question: { field: name } }],
      } as unknown as FieldState
    }

    test('a field not yet given or asked may be asked', async () => {
      assert.isNull(await twice())
    })

    test('a field the operator gave is asked again only to name a conflict', async () => {
      asking({ quantity: true })
      assert.match((await twice(ask(), basis([UNSEEN])))!, /has given this field/)
      assert.isNull(await twice(ask(), basis([], 'Label says 12')))
    })

    test('a field already asked is asked again only with evidence it doesn’t show', async () => {
      asking()
      assert.match((await twice())!, /already asked/)
      assert.match((await twice(ask(), basis([SEEN])))!, /already asked/)
      assert.isNull(await twice(ask(), basis([UNSEEN])))
    })

    test('asking for the identity repeats a question about its part number or maker', async () => {
      for (const name of ['mpn', 'manufacturer']) {
        asking({}, name)
        assert.match((await twice(ask({ fields: ['identity'] })))!, /already asked/)
        assert.isNull(await twice())
      }
    })

    test('an ask about the batch, or a field Review doesn’t ask, has nothing to repeat', async () => {
      asking({ quantity: true })
      assert.isNull(await twice(ask({ subject_id: null })))
      assert.isNull(await twice(ask({ fields: ['research'] })))
    })
  })
})
