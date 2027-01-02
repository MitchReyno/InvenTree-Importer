import { expect, test } from 'vitest'
import type { ProcessingJobDto } from '@invimport/contracts'
import { attemptHeader, H, history, question, status } from '#/test/session-history'
import { waitingQuestion } from './waiting-question'

const OTHER = 'f6000000-0000-4000-8000-00000000000f'
const [attempt] = history([], {
  attempts: [attemptHeader({ state: 'waiting_for_user', session_state: 'waiting_input' })],
}).session.attempts
const waiting = { attempt, standing: 'current' as const, running: false }
const asked = question(4, 4)
const working = status(1, 1, 'Working')

const job = (...ids: string[]) =>
  ({
    questions: ids.map((id) => ({ id, attempt_id: H.attempt, state: 'open' })),
  }) as unknown as ProcessingJobDto

test('a question on screen needs no way to it', () => {
  expect(waitingQuestion(waiting, [asked, working], 'all', job(H.question))).toBeNull()
})

test('one a filter hides is shown from here', () => {
  expect(waitingQuestion(waiting, [asked, working], 'web', job(H.question))).toEqual({
    kind: 'hidden',
    entryId: asked.id,
  })
})

test('one that is not loaded is named', () => {
  expect(waitingQuestion(waiting, [working], 'all', job(H.question))).toEqual({
    kind: 'elsewhere',
    questionId: H.question,
  })
})

test('a card kept for its unsaved answer does not stand in for the question now open', () => {
  expect(waitingQuestion(waiting, [asked], 'all', job(OTHER))).toEqual({
    kind: 'elsewhere',
    questionId: OTHER,
  })
})

test('another lot’s question of a shared session counts by its entry', () => {
  expect(waitingQuestion(waiting, [asked], 'all', job())).toBeNull()
  expect(waitingQuestion(waiting, [working], 'all', undefined)).toEqual({
    kind: 'elsewhere',
    questionId: undefined,
  })
})

test('a session that isn’t waiting needs none', () => {
  const running = { ...waiting, attempt: { ...attempt, state: 'running' as const } }
  expect(waitingQuestion(running, [working], 'all', job(H.question))).toBeNull()
})
