import { describe, expect, it } from 'vitest'
import type { SessionContinuationDto } from '@invimport/contracts'
import {
  answered,
  choiceQuestion,
  fullAnswer,
  quantityQuestion,
  Q,
} from '#/test/answered-questions'
import { answeredLine, newestAnsweredFirst } from './answered-line'
import { sentAnswerValues } from './answer-outcomes'

const stage = 'Examine'
const RUNNING: SessionContinuationDto = { action: 'running', needs: [] }

describe('answeredLine', () => {
  it('says what was chosen and that it waits for the running session', () => {
    const line = answeredLine({
      question: answered(choiceQuestion(), fullAnswer('Contents verified')),
      continuation: RUNNING,
      stage,
    })
    expect(line.icon).toBe('clock')
    expect(line.answer).toEqual({ verb: 'You chose', text: 'Contents verified' })
    expect(line.status).toBe('waiting for Examine to read it')
  })

  // Written out by hand, so a change to the wording shows here: the line renders the read's
  // continuation, whatever the session's state, and works nothing out itself.
  const UNREAD_STATUS: [string, SessionContinuationDto | undefined, string][] = [
    ['running', RUNNING, 'waiting for Examine to read it'],
    ['a message resumes', { action: 'message', needs: [] }, 'Examine will read it when it resumes'],
    ['queued', { action: 'queued', needs: [] }, 'Examine will read it when it resumes'],
    [
      'stopped',
      { action: 'fresh', needs: [], stopped: 'failed' },
      'Examine reads it once a fresh session starts',
    ],
    [
      'paused',
      { action: 'message', needs: ['resume_agents'] },
      "Examine reads it once you resume the batch's agents",
    ],
    [
      'archived and paused',
      { action: 'message', needs: ['resume_agents', 'unarchive'] },
      "Examine reads it once you resume the batch's agents, then press Resume archived batch",
    ],
    [
      'archived and stopped',
      { action: 'fresh', needs: ['unarchive'], stopped: 'failed' },
      'Examine reads it once you press Resume archived batch, then start a fresh session',
    ],
    [
      'held by Match',
      {
        action: 'message',
        needs: [],
        lot: { standing: 'held', via: { job_id: 'j', lot_id: 'l' } },
      },
      'Examine reads it once Match clears this lot',
    ],
    [
      // Clearing Match alone wouldn't wake the session while its batch is paused.
      'held by Match in a paused batch',
      {
        action: 'message',
        needs: ['resume_agents'],
        lot: { standing: 'held', via: { job_id: 'j', lot_id: 'l' } },
      },
      "Examine reads it once you resume the batch's agents and Match clears this lot",
    ],
    [
      'every lot held, in a paused batch',
      {
        action: 'none',
        needs: ['resume_agents'],
        lot: { standing: 'held', via: null },
        waits_for: ['match'],
      },
      "Examine reads it once you resume the batch's agents and Match clears this lot",
    ],
    [
      'taken while a broken identity parks the lot',
      { action: 'message', needs: [], waits_for: ['identity'] },
      "Examine reads it once the lot's identity is current again",
    ],
    [
      'a fresh session Match still holds back',
      { action: 'fresh', needs: [], stopped: 'failed', fresh_refusal: 'match_waiting' },
      'Examine reads it in a fresh session, which can’t start yet: Match doesn’t let this lot’s work start now. Check what Match says for the lot.',
    ],
    [
      'out of the session',
      { action: 'none', needs: [], lot: { standing: 'departed', via: null } },
      'Examine doesn’t read it while this lot is out of the session',
    ],
    [
      'back in the queue',
      { action: 'history', needs: [] },
      'Examine reads it in the lot’s next session',
    ],
    // An older server sends no continuation, so the line says only what is known.
    ['from an older server', undefined, 'Examine hasn’t read it yet'],
  ]

  it.each(UNREAD_STATUS)(
    'says when a session reads an unread answer: %s',
    (_, continuation, status) => {
      const line = answeredLine({
        question: answered(choiceQuestion(), fullAnswer('Contents verified')),
        ...(continuation ? { continuation } : {}),
        stage,
      })
      expect(line.status).toBe(status)
    },
  )

  it('turns the clock into a tick once read, with its time when one was kept', () => {
    const read = answeredLine({
      question: answered(
        choiceQuestion(),
        fullAnswer('Contents verified', {
          delivery: { state: 'read', read_at: '2026-11-24T02:14:00.000Z' },
        }),
      ),
      stage,
    })
    expect(read.icon).toBe('tick')
    expect(read.status).toBe('Examine read it')
    expect(read.readAt).toBe('2026-11-24T02:14:00.000Z')
    const untimed = answeredLine({
      question: answered(
        choiceQuestion(),
        fullAnswer('Contents verified', { delivery: { state: 'read', read_at: null } }),
      ),
      stage,
    })
    expect(untimed.icon).toBe('tick')
    expect(untimed.readAt).toBeNull()
  })

  it('shows a confirmed answer as saved until a read returns the question answered', () => {
    const question = choiceQuestion()
    const values = sentAnswerValues(question, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: '8',
      attempt_id: Q.attempt,
      input_sha256: 'a'.repeat(64),
      steps: [{ step_id: 'labels', value: { kind: 'choice', option_id: 'verified' } }],
    })
    const confirmed = { questionId: question.id, answerId: Q.answer, values, savedAt: 'x' }
    const saved = answeredLine({ question, confirmed, continuation: RUNNING, stage })
    expect(saved.icon).toBe('saved')
    expect(saved.answer?.text).toBe('Contents verified')
    expect(saved.status).toBe('saved')
    // Once the read has it, the read wins and the delivery shows.
    const read = answeredLine({
      question: answered(question, fullAnswer('Contents verified')),
      confirmed,
      continuation: RUNNING,
      stage,
    })
    expect(read.icon).toBe('clock')
  })

  it('marks cut values and labels a several-value answer as answered', () => {
    const line = answeredLine({
      question: answered(
        quantityQuestion(),
        fullAnswer('186 · counted', {
          values: [
            { step_id: 'count', prompt: 'How many?', text: 'a'.repeat(200), truncated: true },
          ],
          delivery: undefined,
        }),
      ),
      stage,
    })
    expect(line.answer).toEqual({ verb: 'You answered', text: `${'a'.repeat(200)}…` })
    // No delivery in the read, so nothing about reading.
    expect(line.status).toBeNull()
    expect(line.icon).toBe('answered')
  })

  it('falls back to the session, or to no details, when the values had no room', () => {
    const compact = answered(choiceQuestion(), {
      answered_at: '2026-11-24T02:12:00.000Z',
      values_omitted: true,
      delivery: { state: 'read', read_at: null },
    })
    expect(answeredLine({ question: compact, stage }).status).toBe(
      'Answered · see the session · Examine read it',
    )
    const runner = answered(choiceQuestion(5, { session_history: false }), {
      answered_at: '2026-11-24T02:12:00.000Z',
      values_omitted: true,
    })
    expect(answeredLine({ question: runner, stage }).status).toBe('Answered · details not shown')
    const stateOnly = answeredLine({ question: answered(choiceQuestion()), stage })
    expect(stateOnly.status).toBe('Answered · see the session')
    expect(stateOnly.answeredAt).toBeNull()
  })
})

describe('newestAnsweredFirst', () => {
  it('puts the newest answer first and untimed answers last in the order asked', () => {
    const lines = [
      answered(choiceQuestion(1)),
      answered(choiceQuestion(2), fullAnswer('a', { answered_at: '2026-11-24T02:10:00.000Z' })),
      answered(choiceQuestion(3), fullAnswer('b', { answered_at: '2026-11-24T02:20:00.000Z' })),
      answered(choiceQuestion(0)),
    ].map((question) => ({ question, line: answeredLine({ question, stage }) }))
    expect(newestAnsweredFirst(lines).map((item) => item.question.id)).toEqual([
      Q.question(3),
      Q.question(2),
      Q.question(0),
      Q.question(1),
    ])
  })
})
