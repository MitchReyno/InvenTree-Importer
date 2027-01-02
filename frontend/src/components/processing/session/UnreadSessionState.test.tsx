import type { ProcessingJobDto } from '@invimport/contracts'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { UnreadSessionState } from './UnreadSessionState'

const job = {
  id: H.job,
  attempt_id: H.attempt,
  state: 'running',
  session_state: 'running',
} as ProcessingJobDto

test.each([
  ['the job’s own session', job, H.attempt, 'Working'],
  ['a view naming none', job, undefined, 'Working'],
  ['another session', job, H.attempt2, ''],
  [
    'a parked lot',
    { ...job, state: 'waiting_for_user' as const, parked: true as const },
    H.attempt,
    '',
  ],
  ['a job with no session', { ...job, session_state: undefined }, H.attempt, ''],
  ['a job not read yet', undefined, H.attempt, ''],
])('by Processing alone, %s', (_, given, attemptId, says) => {
  const { container } = render(
    <UnreadSessionState job={given} standing="current" attemptId={attemptId} />,
  )
  expect(container.textContent).toContain(says)
  expect(container.childElementCount).toBe(says ? 1 : 0)
})
