import {
  CAPTURE_NOTE_MAX_CHARACTERS,
  type ProcessingAnswerV2Dto,
  type QuestionStepDto,
  type SessionAskArgsV2Dto,
} from '@invimport/contracts'
import { assert, describe, expect, test } from 'vitest'
import { steppedAnswerEffects } from './stepped-answers.ts'

type Value = ProcessingAnswerV2Dto['steps'][number]['value']

const choice = (other: boolean): QuestionStepDto => ({
  id: 'maker',
  prompt: 'Who made it?',
  assumption: 'Texas Instruments.',
  answer: {
    kind: 'choice',
    options: [
      { id: 'ti', label: 'Texas Instruments' },
      { id: 'st', label: 'STMicroelectronics' },
    ],
    other,
  },
})
const number: QuestionStepDto = {
  id: 'count',
  prompt: 'How many\nare there?',
  assumption: 'Ten.',
  answer: { kind: 'number' } as QuestionStepDto['answer'],
}
const words: QuestionStepDto = {
  id: 'where',
  prompt: 'Where is it from?',
  assumption: 'Unknown.',
  answer: { kind: 'text' } as QuestionStepDto['answer'],
}

/** The effects of giving each step its value. */
function effects(steps: QuestionStepDto[], values: Record<string, Value>) {
  return steppedAnswerEffects(
    { steps } as SessionAskArgsV2Dto,
    {
      steps: Object.entries(values).map(([step_id, value]) => ({ step_id, value })),
    } as ProcessingAnswerV2Dto,
  )
}

const refused = (step_id: string) =>
  expect.objectContaining({ code: 'invalid_answer', statusCode: 422, stepId: step_id })

describe('stepped-answers', () => {
  test('a number sets the quantity, and every other answer is a line of one note', () => {
    const quantity = { kind: 'number', value: '12', basis: 'counted' } as const
    const result = effects([choice(false), number, words], {
      where: { kind: 'text', text: 'An old\u2028radio' },
      maker: { kind: 'choice', option_id: 'st' },
      count: quantity,
    })

    assert.deepEqual(result, {
      quantity: { value: '12', basis: 'counted' },
      note: 'Who made it? — STMicroelectronics\nWhere is it from? — An old radio',
      delivered: [
        {
          step_id: 'maker',
          value: { kind: 'choice', option_id: 'st', label: 'STMicroelectronics' },
        },
        { step_id: 'count', value: quantity },
        // The session gets the words as they were written.
        { step_id: 'where', value: { kind: 'text', text: 'An old\u2028radio' } },
      ],
    })
  })

  test('a number answered in words leaves the quantity alone', () => {
    const result = effects([number], { count: { kind: 'text', text: 'About a handful' } })

    assert.notProperty(result, 'quantity')
    assert.strictEqual(result.note, 'How many are there? — About a handful')
  })

  test('something else is taken only where it was offered', () => {
    const other: Value = { kind: 'choice', other: 'Motorola' }

    assert.strictEqual(effects([choice(true)], { maker: other }).note, 'Who made it? — Motorola')
    expect(() => effects([choice(false)], { maker: other })).toThrow(refused('maker'))
  })

  test('every step needs one answer of its own kind', () => {
    const text: Value = { kind: 'text', text: 'x' }
    const picked: Value = { kind: 'choice', option_id: 'ti' }
    for (const [step, value] of [
      [choice(true), text],
      [choice(true), { kind: 'choice', option_id: 'gone' }],
      [number, picked],
      [words, picked],
    ] as [QuestionStepDto, Value][]) {
      expect(() => effects([step], { [step.id]: value })).toThrow(refused(step.id))
    }
    expect(() => effects([words, number], { where: text })).toThrow(refused('count'))
    assert.throws(() => effects([words], { where: text, elsewhere: text }), 'invalid_answer')
    expect(() =>
      steppedAnswerEffects(
        { steps: [words] } as SessionAskArgsV2Dto,
        {
          steps: [
            { step_id: 'where', value: text },
            { step_id: 'where', value: text },
          ],
        } as ProcessingAnswerV2Dto,
      ),
    ).toThrow(refused('where'))
  })

  test('words that cannot be stored, or make the note too long, name their step', () => {
    const answer = (text: string) => effects([words], { where: { kind: 'text', text } })
    const room = CAPTURE_NOTE_MAX_CHARACTERS - 'Where is it from? — '.length

    expect(() => answer('a\u0000b')).toThrow(refused('where'))
    // Counted in characters, as the note's limit is.
    assert.lengthOf([...answer('😀'.repeat(room)).note!], CAPTURE_NOTE_MAX_CHARACTERS)
    expect(() => answer('x'.repeat(room + 1))).toThrow(refused('where'))
  })
})
