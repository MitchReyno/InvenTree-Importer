import { describe, expect, it } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { AnswerEffectDto } from '@invimport/contracts'
import { choiceQuestion, Q, quantityQuestion } from '#/test/answered-questions'
import {
  answerEffectsSentence,
  answerEffectsText,
  answerPayloadText,
  assumptionLine,
  confirmedAnswerRefusal,
  questionKindLabel,
  stepAnswerText,
  stepKinds,
} from './question-summary'

const NUMBER = { kind: 'number', value: '380', basis: 'estimated' } as const

describe('question-summary', () => {
  it('says how a question is answered', () => {
    expect(questionKindLabel(stepKinds(choiceQuestion().steps))).toBe('choose one of 2')
    expect(questionKindLabel(stepKinds(quantityQuestion().steps))).toBe('a number')
    expect(questionKindLabel([{ kind: 'text' }])).toBe('in words')
    expect(questionKindLabel([{ kind: 'text' }, { kind: 'number' }])).toBe('2 steps')
    expect(assumptionLine(['200', 'New'])).toBe('200 · New')
  })

  it('gives an answer in words, a choice by its label', () => {
    const picked = { kind: 'choice', option_id: 'verified' } as const

    expect(stepAnswerText({ ...picked, label: 'Contents verified' }, () => 'Other')).toBe(
      'Contents verified',
    )
    expect(stepAnswerText(picked, () => 'Contents verified')).toBe('Contents verified')
    expect(stepAnswerText(picked)).toBe('verified')
    expect(stepAnswerText({ kind: 'choice', other: 'Half of them' })).toBe('Half of them')
    expect(
      answerPayloadText({
        question_id: Q.question(1),
        answer_id: Q.answer,
        steps: [
          { step_id: 'count', value: NUMBER },
          { step_id: 'why', value: { kind: 'text', text: 'By weight' } },
        ],
      }),
    ).toBe('380 estimated · By weight')
  })

  it('takes only the server’s refusal of the answer as nothing saved', () => {
    expect(confirmedAnswerRefusal(new IntakeRequestError(422, 'invalid_answer', 'count'))).toEqual({
      kind: 'invalid',
      stepId: 'count',
    })
    expect(confirmedAnswerRefusal(new IntakeRequestError(500, 'invalid_answer'))).toBeNull()
    expect(confirmedAnswerRefusal(new IntakeRequestError(409, 'batch_archived'))).toEqual({
      kind: 'retry',
      beforeLookup: false,
      message: 'Resume this batch before changing it.',
    })
    expect(confirmedAnswerRefusal(new IntakeRequestError(400, 'invalid_request'))).toMatchObject({
      kind: 'retry',
      beforeLookup: true,
    })
    expect(confirmedAnswerRefusal(new TypeError('Failed to fetch'))).toBeNull()
  })

  it.each([
    [412, 'stale_question'],
    [412, 'revision_conflict'],
    [409, 'payload_conflict'],
    [404, 'question_not_found'],
  ])('takes %i %s as a question that moved on', (status, code) => {
    expect(confirmedAnswerRefusal(new IntakeRequestError(status, code))).toEqual({ kind: 'stale' })
    expect(confirmedAnswerRefusal(new IntakeRequestError(500, code))).toBeNull()
  })

  it('says what an answer changed', () => {
    const effects: AnswerEffectDto[] = [
      { kind: 'quantity', lot_id: Q.lot, value: '380', basis: 'estimated' },
      { kind: 'note', subject_id: Q.lot },
    ]

    expect(answerEffectsText(effects)).toBe('Lot quantity set to 380 (estimated) · note added')
    expect(answerEffectsText(effects.slice(1))).toBe('Note added')
    expect(answerEffectsText([])).toBe('')
    expect(answerEffectsSentence(effects, () => 'packet A')).toBe(
      'Packet A’s quantity is now 380 (estimated); a note was added',
    )
  })
})
