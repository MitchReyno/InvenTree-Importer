import { expect, test } from 'vitest'
import type { ProcessingJobDto } from '@invimport/contracts'
import { attemptHeader, H, history } from '#/test/session-history'
import { shownSession } from './shown-session'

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
