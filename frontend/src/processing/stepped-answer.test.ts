import { describe, expect, it } from 'vitest'
import { choiceQuestion, quantityQuestion } from '#/test/answered-questions'
import {
  draftStarted,
  emptyDraft,
  OTHER_OPTION,
  STEP_TEXT_MAX_CHARACTERS,
  stepComplete,
  steppedAnswerInput,
  stepValue,
  textTooLong,
  validQuantity,
  type ChoiceDraft,
  type NumberDraft,
  type StepDraft,
} from './stepped-answer'

const choice = (change: Partial<ChoiceDraft> = {}): ChoiceDraft => ({
  kind: 'choice',
  option: '',
  other: '',
  ...change,
})

const number = (change: Partial<NumberDraft> = {}): NumberDraft => ({
  kind: 'number',
  value: '',
  basis: 'counted',
  another: false,
  inWords: false,
  words: '',
  ...change,
})

const text = (value: string): StepDraft => ({ kind: 'text', text: value })

describe('stepped-answer', () => {
  it('starts each step empty, as nothing the operator would lose', () => {
    const [labels] = choiceQuestion().steps
    const [count] = quantityQuestion().steps

    expect(emptyDraft(labels)).toEqual(choice())
    expect(emptyDraft(count)).toEqual(number())
    expect(emptyDraft({ ...count, answer: { kind: 'text' } })).toEqual(text(''))
    expect([choice(), number(), text('')].map(draftStarted)).toEqual([false, false, false])
  })

  it.each([
    choice({ option: 'verified' }),
    choice({ other: 'Half' }),
    number({ value: '3' }),
    number({ another: true }),
    number({ words: 'A few' }),
    number({ basis: 'estimated' }),
    number({ inWords: true }),
    text('Half'),
  ])('counts any change as started: %o', (draft) => {
    expect(draftStarted(draft)).toBe(true)
  })

  it('can send a choice once one is picked, and Something else once it says what', () => {
    expect(stepComplete(choice())).toBe(false)
    expect(stepComplete(choice({ option: 'verified' }))).toBe(true)
    expect(stepComplete(choice({ option: OTHER_OPTION, other: ' ' }))).toBe(false)
    expect(stepComplete(choice({ option: OTHER_OPTION, other: 'Half' }))).toBe(true)
  })

  it('can send a number that is a quantity, or words in its place', () => {
    expect(stepComplete(number({ value: '380' }))).toBe(true)
    expect(stepComplete(number({ value: '380 or so' }))).toBe(false)
    expect(stepComplete(number({ value: '380', inWords: true }))).toBe(false)
    expect(stepComplete(number({ inWords: true, words: 'A few' }))).toBe(true)
    expect(['1', '0.5', '0.000001'].map(validQuantity)).toEqual([true, true, true])
    expect(['0', '-1', '1.50', '1e3', '0.1234567', ''].map(validQuantity)).toEqual(
      Array(6).fill(false),
    )
  })

  it('limits words by characters, not UTF-16 units', () => {
    const longest = '😀'.repeat(STEP_TEXT_MAX_CHARACTERS)

    expect(textTooLong(longest)).toBe(false)
    expect(stepComplete(text(longest))).toBe(true)
    expect(textTooLong(`${longest}a`)).toBe(true)
    expect(stepComplete(text(`${longest}a`))).toBe(false)
  })

  it('sends what was meant: the option, or the words given instead', () => {
    expect(stepValue(choice({ option: 'verified', other: 'Half' }))).toEqual({
      kind: 'choice',
      option_id: 'verified',
    })
    expect(stepValue(choice({ option: OTHER_OPTION, other: 'Half' }))).toEqual({
      kind: 'choice',
      other: 'Half',
    })
    expect(stepValue(number({ value: '3', basis: 'estimated', words: 'A few' }))).toEqual({
      kind: 'number',
      value: '3',
      basis: 'estimated',
    })
    expect(stepValue(number({ value: '3', inWords: true, words: 'A few' }))).toEqual({
      kind: 'text',
      text: 'A few',
    })
  })

  it('pins the answer to the question and the batch it was read with', () => {
    const question = choiceQuestion()
    const input = steppedAnswerInput(question, '7', [choice({ option: 'verified' })])

    expect(input).toEqual({
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: question.revision,
      expected_capture_revision: '7',
      attempt_id: question.attempt_id,
      input_sha256: question.input_sha256,
      steps: [{ step_id: 'labels', value: { kind: 'choice', option_id: 'verified' } }],
    })
    expect(Object.isFrozen(input)).toBe(true)
    expect(() => steppedAnswerInput(question, '7', [choice()])).toThrow('invalid_contract')
  })
})
