import { expect, test } from 'vitest'
import { attemptHeader, H, history, question, status } from '#/test/session-history'
import { waitingQuestion } from './waiting-question'

const OTHER = 'f6000000-0000-4000-8000-00000000000f'
const [attempt] = history([], {
  attempts: [attemptHeader({ state: 'waiting_for_user', session_state: 'waiting_input' })],
}).session.attempts
const waiting = { attempt, standing: 'current' as const, running: false }
const asked = question(4, 4)
const working = status(1, 1, 'Working')

test('a question on screen needs no way to it', () => {
  expect(waitingQuestion(waiting, [asked, working], 'all', [H.question])).toBeNull()
})

test('one a filter hides is shown from here', () => {
  expect(waitingQuestion(waiting, [asked, working], 'web', [H.question])).toEqual({
    kind: 'hidden',
    entryId: asked.id,
  })
})

test('one that is not loaded is named', () => {
  expect(waitingQuestion(waiting, [working], 'all', [H.question])).toEqual({
    kind: 'elsewhere',
    questionId: H.question,
  })
})

test('a card kept for its unsaved answer does not stand in for the question now open', () => {
  expect(waitingQuestion(waiting, [asked], 'all', [OTHER])).toEqual({
    kind: 'elsewhere',
    questionId: OTHER,
  })
})

test('before a verified read, the loaded entries say which are open', () => {
  expect(waitingQuestion(waiting, [asked], 'all', undefined)).toBeNull()
  expect(waitingQuestion(waiting, [working], 'all', undefined)).toEqual({
    kind: 'elsewhere',
    questionId: undefined,
  })
})

test('a session whose questions are all answered here leads nowhere', () => {
  expect(waitingQuestion(waiting, [working], 'all', [])).toBeNull()
})

test('a session that isn’t waiting needs none', () => {
  const running = { ...waiting, attempt: { ...attempt, state: 'running' as const } }
  expect(waitingQuestion(running, [working], 'all', [H.question])).toBeNull()
})
