import { expect, test } from 'vitest'
import type { ProcessingJobDto } from '@invimport/contracts'
import { attemptHeader, H, history } from '#/test/session-history'
import { attemptUnderWay, emptySession, shownSession } from './shown-session'

const { session } = history([], { attempts: [attemptHeader()] })

const job = (fields: Partial<ProcessingJobDto>) =>
  ({ id: H.job, attempt_id: H.attempt, state: 'running', ...fields }) as ProcessingJobDto

test('the session Processing names stands as Processing says; any other as its history says', () => {
  const ready = job({ state: 'ready', session_state: 'finished' })
  const named = shownSession(session, 'unavailable', { job: ready, standing: 'current' })
  expect(named).toMatchObject({ attempt: { state: 'ready' }, standing: 'current', running: false })

  const other = { job: { ...ready, attempt_id: H.attempt2 }, standing: 'current' as const }
  expect(shownSession(session, 'unavailable', other)).toMatchObject({
    attempt: { state: 'running' },
    standing: 'unavailable',
    running: true,
  })
})

test.each(['cancelled', 'superseded'] as const)(
  'a %s attempt is not at work, though its session still reads as running',
  (state) => {
    const stopped = { job: job({ state, session_state: 'running' }), standing: 'current' as const }
    expect(shownSession(session, 'current', stopped).running).toBe(false)
  },
)

test('a parked lot’s wait for the operator is not its session’s', () => {
  const parked = job({ state: 'waiting_for_user', session_state: 'waiting_input', parked: true })
  const { attempt } = shownSession(session, 'current', { job: parked, standing: 'current' })
  expect(attempt.state).toBe('running')
})

test.each([
  ['running', 'running', 'working', true],
  ['queued', 'queued', 'waiting', true],
  ['waiting_for_user', 'waiting_input', null, true],
  ['waiting_for_login', 'waiting_for_login', null, true],
  ['ready', 'finished', 'ended', false],
  ['cancelled', 'cancelled', 'ended', false],
  ['failed', 'failed', null, false],
  ['interrupted', 'interrupted', null, false],
] as const)(
  'an empty session that is %s (%s) reads %s',
  (state, session_state, doing, underWay) => {
    const [attempt] = history([], { attempts: [attemptHeader({ state, session_state })] }).session
      .attempts
    const running = session_state === 'running'

    expect(emptySession({ attempt, running, standing: 'current' }, attempt, 'current')).toBe(doing)
    expect(attemptUnderWay(attempt)).toBe(underWay)
  },
)

test('an empty session claims only what both its reads can back', () => {
  const states = [
    ['running', 'running'],
    ['queued', 'queued'],
    ['ready', 'finished'],
    ['cancelled', 'cancelled'],
    ['cancelled', 'cancelling'],
    ['cancelled', 'running'],
  ] as const
  const standings = ['current', 'updating', 'unavailable'] as const
  const cases = states.flatMap((processed) =>
    states.flatMap((listed) =>
      standings.flatMap((processing) =>
        standings.map((read) => ({ processed, listed, processing, read })),
      ),
    ),
  )

  for (const { processed, listed, processing, read } of cases) {
    const [state, session_state] = processed
    const said = emptySession(
      {
        attempt: { ...session.attempts[0], state, session_state },
        running: state === 'running',
        standing: processing,
      },
      { state: listed[0], session_state: listed[1] },
      read,
    )
    const reachable = processing !== 'unavailable' && read !== 'unavailable'
    const allowed = {
      working: reachable && state === 'running',
      waiting: reachable && state === 'queued',
      ended:
        reachable &&
        read === 'current' &&
        ['ready', 'cancelled'].includes(state) &&
        ['finished', 'cancelled'].includes(listed[1]),
    }
    const expected = Object.entries(allowed).find(([, holds]) => holds)?.[0] ?? 'unread'

    expect(said, JSON.stringify({ processed, listed, processing, read })).toBe(expected)
  }
})
