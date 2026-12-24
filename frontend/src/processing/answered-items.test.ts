import { describe, expect, it } from 'vitest'
import type {
  ProcessingJobDto,
  ProcessingQuestionDto,
  SessionContinuationDto,
} from '@invimport/contracts'
import {
  answered,
  choiceQuestion,
  fullAnswer,
  Q,
  quantityQuestion,
} from '#/test/answered-questions'
import { answeredItems, closedLinks, isAnswered } from './answered-items'
import type { ConfirmedAnswer } from './answer-outcomes'

const BATCH = '10000000-0000-4000-8000-000000000001'

const none = () => undefined

/** An Examine job asking these questions, with only the fields the lines read. */
const job = (questions: ProcessingQuestionDto[], continuation?: SessionContinuationDto) =>
  ({ id: Q.job, stage: 'examine', questions, continuation }) as unknown as ProcessingJobDto

const confirmedHere = (questionId: string): ConfirmedAnswer => ({
  questionId,
  answerId: Q.answer,
  values: [{ step_id: 'count', prompt: 'How many?', text: '380 · counted', truncated: false }],
  savedAt: '2026-11-24T03:00:00.000Z',
})

describe('answeredItems', () => {
  const context = {
    batchId: BATCH,
    confirmed: none,
    liveLotLabel: (lotId: string | null) => (lotId === Q.lot ? 'Packet A' : undefined),
    stageName: () => 'Examine',
  }

  it('lists only answered questions, the newest answer first', () => {
    const early = answered(choiceQuestion(1), fullAnswer('Contents verified'))
    const late = answered(
      choiceQuestion(2),
      fullAnswer('Not checked', { answered_at: '2026-11-24T02:30:00.000Z' }),
    )

    const items = answeredItems([job([early, choiceQuestion(3), late])], context)

    expect(items.map((item) => item.question.id)).toEqual([late.id, early.id])
    expect(items[1].line.answer).toEqual({ verb: 'You chose', text: 'Contents verified' })
  })

  it('includes a question this tab answered before the read says so', () => {
    const question = quantityQuestion(4)

    const confirmed = (questionId: string) =>
      questionId === question.id ? confirmedHere(questionId) : undefined

    expect(isAnswered(question, none)).toBe(false)
    expect(isAnswered(question, confirmed)).toBe(true)
    expect(answeredItems([job([question])], { ...context, confirmed })).toHaveLength(1)
  })

  it('says when the job’s own session reads the answer', () => {
    const question = answered(
      choiceQuestion(1),
      fullAnswer('Contents verified', { delivery: { state: 'waiting', read_at: null } }),
    )
    const [item] = answeredItems([job([question], { action: 'running', needs: [] })], context)

    expect(item.line.status).toBe('waiting for Examine to read it')
  })

  it('links the session that asked, and the lot while it is live', () => {
    const question = answered(choiceQuestion(1), fullAnswer('Contents verified'))
    const [item] = answeredItems([job([question])], context)
    const [retired] = answeredItems([job([question])], { ...context, liveLotLabel: none })

    expect(item.sessionHref).toContain(BATCH)
    expect(item.sessionHref).toContain(Q.job)
    expect(item.sessionHref).toContain(Q.attempt)
    expect(item.lot?.label).toBe('Packet A')
    expect(item.lot?.href).toContain(Q.lot)
    expect(retired).not.toHaveProperty('lot')
  })
})

describe('closedLinks', () => {
  it('leads to the question that replaced it, and to the session it kept', () => {
    const replaced = choiceQuestion(1, { state: 'superseded', replaced_by: Q.question(2) })
    const links = closedLinks([job([replaced])], replaced, BATCH)

    expect(links.replacementHref).toContain(Q.question(2))
    expect(links.sessionHref).toContain(Q.attempt)
  })

  it('leads nowhere when there is neither, or when its job is gone', () => {
    const plain = choiceQuestion(1, { state: 'superseded', session_history: false })
    const replaced = choiceQuestion(1, { state: 'superseded', replaced_by: Q.question(2) })
    const nowhere = { replacementHref: undefined, sessionHref: undefined }

    expect(closedLinks([job([plain])], plain, BATCH)).toEqual(nowhere)
    expect(closedLinks([], replaced, BATCH)).toEqual(nowhere)
  })
})
