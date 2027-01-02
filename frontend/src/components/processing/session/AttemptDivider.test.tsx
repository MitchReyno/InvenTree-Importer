import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { SessionHistoryAttemptDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { at, attemptHeader, H, history } from '#/test/session-history'
import { AttemptDivider } from './AttemptDivider'

type Props = Parameters<typeof AttemptDivider>[0]

function show(attempt: Partial<SessionHistoryAttemptDto> = {}, props: Partial<Props> = {}) {
  // The history fixture checks the attempt against the contract.
  const [header] = history([], { attempts: [attemptHeader(attempt)] }).session.attempts

  return render(<AttemptDivider attempt={header} {...props} />).container
}

const failed = { state: 'failed', session_state: 'failed' } as const
const reader = { rawOutput: vi.fn(), rawOutputTurn: vi.fn() }
const fresh = { attemptId: H.attempt, run: vi.fn(), disabled: false }

test('a running attempt says why it started, leaves its state to the header, and offers no recovery', () => {
  const container = show({}, { startFresh: fresh, rawOutput: reader })
  expect(screen.getByRole('separator', { name: 'Attempt 1 · first attempt' })).toBeVisible()
  expect(container.querySelector('time')).toHaveAttribute('datetime', at(1))
  expect(container).not.toHaveTextContent('Running')
  expect(screen.queryByRole('button')).toBeNull()
})

test('an attempt whose reason isn’t kept says only its number', () => {
  show({ number: 3, started_because: null } as Partial<SessionHistoryAttemptDto>)
  expect(screen.getByRole('separator', { name: 'Attempt 3' })).toBeVisible()
})

test.each([
  ['transition', 'Finished · ended'],
  ['last_activity', 'Finished · last activity'],
])('an end known from %s says how it is known', (source, words) => {
  const ended = { at: at(9), source } as SessionHistoryAttemptDto['ended']
  const container = show({ state: 'ready', session_state: 'finished', ended })
  expect(container).toHaveTextContent(words)
  expect(container.querySelectorAll('time')[1]).toHaveAttribute('datetime', at(9))
})

test('a failed attempt can be started fresh and its raw output read', async () => {
  const run = vi.fn()
  const container = show(failed, { startFresh: { ...fresh, run }, rawOutput: reader })
  expect(screen.getByRole('button', { name: /raw output/i })).toBeVisible()
  expect(container).toHaveTextContent('the cause wasn’t recorded')
  await userEvent.click(screen.getByRole('button', { name: 'Start fresh' }))
  expect(run).toHaveBeenCalledTimes(1)
})

test('a refused fresh start gives its reason', async () => {
  const run = vi.fn()
  show(failed, { startFresh: { ...fresh, run, disabled: true, reason: 'The batch is paused.' } })
  const button = screen.getByRole('button', { name: 'Start fresh' })
  expect(button).toHaveAccessibleDescription('The batch is paused.')
  await userEvent.click(button)
  expect(run).not.toHaveBeenCalled()
})
