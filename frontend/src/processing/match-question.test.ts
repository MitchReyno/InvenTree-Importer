import { describe, expect, it } from 'vitest'
import type { MatchAnswerRecordDto, MatchQuestionDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { WritesBlocked } from '#/lifecycle/write-gate'
import { matchPart, matchQuestion } from '#/test/match'
import {
  answerWords,
  batchAddStockQuestions,
  batchTarget,
  matchAnswerInput,
  matchAnswerRefusal,
  matchCommandFailure,
  matchQuestionView,
  matchStanding,
} from './match-question'

const refused = (status: number, code: string) => new IntakeRequestError(status, code)

describe('a match question', () => {
  it('shows the first line of its reason, as the card lists the candidates', () => {
    const question = matchQuestion()

    expect(matchQuestionView(question)).toEqual({
      title: 'Is this IC-1?',
      reason: 'InvenTree has a Part like it.',
      steps: question.steps,
    })
  })

  it('is answered at the revision it was read at', () => {
    const answer = (option: string) =>
      matchAnswerInput(matchQuestion(), [{ kind: 'choice', option, other: '' }])

    expect(answer('new_part')).toEqual({
      expected_question_revision: '2',
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
    })
    expect(() => answer('')).toThrow('invalid_contract')
  })

  it('takes an answer only while it is open as it was read', () => {
    const pinned = matchQuestion()

    expect(matchStanding(pinned, pinned, false)).toBe('open')
    expect(matchStanding(pinned, pinned, true)).toBe('answered_here')
    expect(matchStanding(pinned, undefined, false)).toBe('gone')
    expect(matchStanding(pinned, matchQuestion({ state: 'answered' }), false)).toBe(
      'answered_elsewhere',
    )
    expect(matchStanding(pinned, matchQuestion({ state: 'superseded' }), false)).toBe('replaced')
    expect(matchStanding(pinned, matchQuestion({ revision: '3' }), false)).toBe('closed')
  })
})

describe('a refused answer', () => {
  it('is told apart by its status and code', () => {
    expect(matchAnswerRefusal(refused(409, 'stale_question'))).toEqual({ kind: 'stale' })
    expect(matchAnswerRefusal(refused(409, 'match_waiting'))).toMatchObject({ kind: 'retry' })
    expect(matchAnswerRefusal(refused(422, 'invalid_match_answer'))).toEqual({ kind: 'invalid' })
    expect(matchAnswerRefusal(refused(409, 'subject_retired'))).toMatchObject({
      kind: 'retry',
      beforeLookup: false,
    })
    expect(matchAnswerRefusal(refused(500, 'stale_question'))).toBeNull()
    expect(matchAnswerRefusal(refused(500, 'match_waiting'))).toBeNull()
    expect(matchAnswerRefusal(refused(500, 'invalid_match_answer'))).toBeNull()
    expect(matchAnswerRefusal(new TypeError('Failed to fetch'))).toBeNull()
  })

  it.each([
    ['match_waiting', /still searching/],
    ['match_not_searchable', /couldn’t start a search for any lot in this check/],
    ['stale_question', /answered or replaced/],
    ['batch_archived', /archived/],
    ['subject_retired', /split or merged/],
    ['a_code_added_later', /did not accept/],
  ])('of a command says what %s means', (code, words) => {
    expect(matchCommandFailure(refused(409, code))).toMatch(words)
  })

  it('says a first send that was blocked wasn’t sent', () => {
    expect(matchCommandFailure(new WritesBlocked('update_required'))).toMatch(/reload the page/)
    expect(matchCommandFailure(new TypeError('Failed to fetch'))).toMatch(/^Not confirmed/)
  })

  it('is not confirmed without a reply, after a server error, or when it says nothing of an earlier send', () => {
    for (const failure of [
      new TypeError('Failed to fetch'),
      refused(500, 'internal_error'),
      new WritesBlocked('update_required'),
    ]) {
      expect(matchCommandFailure(failure, true)).toMatch(/^Not confirmed/)
    }
  })
})

describe('adding stock to each', () => {
  const takes = (change: Partial<MatchQuestionDto>) =>
    batchAddStockQuestions([matchQuestion(change)]).length === 1

  it('takes an open question about one exact Part', () => {
    expect(takes({})).toBe(true)
    expect(batchTarget(matchQuestion())).toBe('IC-1')
    expect(batchTarget(matchQuestion({ candidates: [] }))).toBeUndefined()
  })

  it('leaves out one that would choose for the operator', () => {
    const [step] = matchQuestion().steps
    const choice = step.answer as Extract<typeof step.answer, { kind: 'choice' }>
    const newFirst = { ...step, answer: { ...choice, options: [...choice.options].reverse() } }

    expect(takes({ state: 'answered' })).toBe(false)
    expect(takes({ kind: 'conflict' })).toBe(false)
    expect(takes({ candidates: [matchPart({ verdict: 'possible' })] })).toBe(false)
    expect(takes({ candidates: [matchPart(), matchPart()] })).toBe(false)
    expect(takes({ candidates: [] })).toBe(false)
    expect(takes({ steps: [newFirst] })).toBe(false)
    expect(takes({ steps: [{ ...step, answer: { kind: 'text' } }] })).toBe(false)
  })
})

describe('answerWords', () => {
  const words = (answer: Omit<MatchAnswerRecordDto, 'answered_at'>) =>
    answerWords(matchQuestion(), { answered_at: '2026-11-24T02:05:00.000Z', ...answer })

  it('says what was decided, and about which Part', () => {
    expect(words({ decision: 'add_stock', part_pk: '144' })).toBe('Add stock to IC-1')
    expect(words({ decision: 'fill_gaps', part_pk: '144' })).toBe(
      'Add stock to IC-1, and fill what’s missing',
    )
    expect(words({ decision: 'add_stock', part_pk: '9' })).toBe('Add stock to the existing Part')
    const [step] = matchQuestion().steps
    const options = [
      { id: 'add_stock_own', label: 'Add stock to RES-0144' },
      { id: 'new_part', label: 'It’s a new Part' },
    ]
    const own = matchQuestion({
      steps: [{ ...step, answer: { kind: 'choice', options, other: true } }],
    })
    const answered_at = '2026-11-24T02:05:00.000Z'
    expect(answerWords(own, { answered_at, decision: 'add_stock', part_pk: '9' })).toBe(
      'Add stock to RES-0144',
    )
    expect(words({ decision: 'new_part' })).toBe('It’s a new Part')
    expect(words({ decision: 'already_imported' })).toBe('Already imported: the lot is left out')
    expect(words({ text: 'Ask me later' })).toBe('Something else: “Ask me later”')
    expect(words({})).toBe('Answered')
  })
})
