import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANSWER_SUMMARY_TEXT_MAX_CHARACTERS, type QuestionStepValueDto } from '@invimport/contracts'
import { choiceQuestion, Q } from '#/test/answered-questions'
import { createAnswerOutcomes, sentAnswerValues, type ConfirmedAnswer } from './answer-outcomes'

const ANSWER: ConfirmedAnswer = {
  questionId: Q.question(1),
  answerId: Q.answer,
  values: [],
  savedAt: '2026-11-24T03:00:00.000Z',
}
const NEXT = { kind: 'question', questionId: Q.question(2) } as const

/** A focusable control on the page. */
function control() {
  const element = document.createElement('button')
  document.body.append(element)

  return element
}

describe('sentAnswerValues', () => {
  const question = choiceQuestion()
  const [{ prompt }] = question.steps

  const sent = (value: QuestionStepValueDto, step_id = 'labels') =>
    sentAnswerValues(question, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: '1',
      attempt_id: Q.attempt,
      input_sha256: 'a'.repeat(64),
      steps: [{ step_id, value }],
    })

  it('reads each value as a saved one is summarised', () => {
    const line = { step_id: 'labels', prompt, truncated: false }

    expect(sent({ kind: 'choice', option_id: 'verified' })).toEqual([
      { ...line, text: 'Contents verified' },
    ])
    expect(sent({ kind: 'choice', option_id: 'unlisted' })).toEqual([{ ...line, text: 'unlisted' }])
    expect(sent({ kind: 'choice', other: 'Half' })).toEqual([{ ...line, text: 'Half' }])
    expect(sent({ kind: 'text', text: 'Half' })).toEqual([{ ...line, text: 'Half' }])
    expect(sent({ kind: 'number', value: '3', basis: 'counted' })).toEqual([
      { ...line, text: '3 · counted' },
    ])
    expect(sent({ kind: 'text', text: 'Half' }, 'another')).toEqual([])
  })

  it('cuts a long one by characters, and says so', () => {
    const longest = '😀'.repeat(ANSWER_SUMMARY_TEXT_MAX_CHARACTERS)

    expect(sent({ kind: 'text', text: longest })).toMatchObject([
      { text: longest, truncated: false },
    ])
    expect(sent({ kind: 'text', text: `${longest}a` })).toMatchObject([
      { text: longest, truncated: true },
    ])
  })
})

describe('createAnswerOutcomes', () => {
  afterEach(() => document.body.replaceChildren())

  it('keeps a confirmed answer until a read returns it', () => {
    const store = createAnswerOutcomes()
    const listener = vi.fn()
    const leave = store.subscribe(listener)

    store.record(ANSWER, null, null)
    expect(store.get(ANSWER.questionId)).toBe(ANSWER)
    store.prune(new Set([Q.question(9)]))
    expect(store.get(ANSWER.questionId)).toBe(ANSWER)
    expect([store.version(), listener.mock.calls.length]).toEqual([1, 1])
    store.prune(new Set([ANSWER.questionId]))
    expect(store.get(ANSWER.questionId)).toBeUndefined()
    expect([store.version(), listener.mock.calls.length]).toEqual([2, 2])
    leave()
    store.record(ANSWER, null, null)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('moves focus on from where the answer was sent', () => {
    const store = createAnswerOutcomes()
    const send = control()
    send.focus()

    store.record(ANSWER, NEXT, send)
    expect(store.pendingFocus()).toBe(NEXT)
  })

  it('leaves focus where the operator has moved it', () => {
    const send = control()
    const elsewhere = control()
    const before = createAnswerOutcomes()
    elsewhere.focus()
    before.record(ANSWER, NEXT, send)
    expect(before.pendingFocus()).toBeNull()

    const after = createAnswerOutcomes()
    send.focus()
    after.record(ANSWER, NEXT, send)
    elsewhere.focus()
    expect(after.pendingFocus()).toBeNull()
    // Going back doesn't bring the move back.
    send.focus()
    expect(after.pendingFocus()).toBeNull()
  })

  it('is done once the placed element is still on the page', () => {
    const store = createAnswerOutcomes()
    const next = control()
    store.record(ANSWER, NEXT, null)

    next.focus()
    store.focusPlaced(next)
    expect(store.pendingFocus()).toBeNull()
    next.remove()
    expect(store.pendingFocus()).toBeNull()
  })

  it('moves focus again when a remount removed the element it was on', () => {
    const store = createAnswerOutcomes()
    const next = control()
    store.record(ANSWER, NEXT, null)
    next.focus()
    store.focusPlaced(next)
    next.remove()

    expect(store.pendingFocus()).toBe(NEXT)
    control().focus()
    expect(store.pendingFocus()).toBeNull()
  })
})
