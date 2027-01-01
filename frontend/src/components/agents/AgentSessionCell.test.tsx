import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { AgentSessionDto } from '@invimport/contracts'
import { sessionPageHref } from '#/navigation/batch-route'
import { S, sessionRow } from '#/test/agent-sessions'
import { render } from '#/test/render'
import { AgentSessionCell } from './AgentSessionCell'

type Props = Parameters<typeof AgentSessionCell>[0]

const failed = { state: 'failed', session_state: 'failed' } as const
const page = sessionPageHref(S.batch(1), 'research', S.job(1), S.attempt(1))
const live: Props['names'] = {
  titles: new Map(),
  liveLots: new Set([S.lot(1)]),
} as unknown as Props['names']

const LOT_FAILED = { kind: 'job', state: 'failed', sessionState: 'failed' } as const

function show(session: Partial<AgentSessionDto>, props: Partial<Props> = {}) {
  render(
    <AgentSessionCell
      session={sessionRow(session)}
      title="Research · Packet A"
      subject="Packet A"
      names={undefined}
      freshReason={undefined}
      {...props}
    />,
  )
}

const recovery = () => screen.queryByRole('group', { name: 'Recover Research · Packet A' })

test('a session opens its page and shows its latest status', () => {
  show({
    state: 'running',
    session_state: 'running',
    latest_status: { text: 'Reading the datasheet', at: '2026-11-06T01:05:00.000Z' },
  })
  expect(screen.getByRole('link', { name: 'Open session: Research · Packet A' })).toHaveAttribute(
    'href',
    page,
  )
  expect(screen.getByText('Reading the datasheet')).toBeVisible()
  expect(recovery()).toBeNull()
})

test('a session waiting for an answer holds no slot', () => {
  show({ state: 'waiting_for_user', session_state: 'waiting_input' })
  expect(screen.getByText('holds no slot')).toBeVisible()
})

test.each([
  ['an ended session’s', 'cancelled', 'cancelling', true],
  ['a running session’s', 'running', 'running', false],
] as const)('%s slot is explained only once it has ended', (_case, state, session_state, said) => {
  show({ state, session_state, occupies_lane: true })
  expect(screen.queryByText(/still holds its slot/) !== null).toBe(said)
})

test('a failed session can be started fresh from its page, and its failure opened', async () => {
  show({ ...failed, start_fresh: { allowed: true } })
  const actions = within(recovery()!)
  expect(actions.getByRole('link', { name: 'Start fresh' })).toHaveAttribute('href', page)
  // Folded, the row keeps the one-line summary of the failure.
  expect(screen.queryByRole('region', { name: 'Session failure' })).toBeNull()

  const cause = () => screen.getAllByText(/the cause wasn’t recorded/)

  expect(cause()).toHaveLength(1)
  const details = actions.getByRole('button', { name: 'Failure details' })
  expect(details).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(details)
  expect(details).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('region', { name: 'Session failure' })).toBeVisible()
  // The section takes the summary's place.
  expect(cause()).toHaveLength(1)
})

test('where it can’t be started fresh, the reason is given and nothing links there', () => {
  show(failed, { freshReason: 'Updating…' })
  const actions = within(recovery()!)
  expect(actions.queryByRole('link', { name: 'Start fresh' })).toBeNull()
  expect(actions.getByRole('button', { name: 'Start fresh' })).toHaveAccessibleDescription(
    'Updating…',
  )
})

test('its lot is linked in Review only while the lot is live', () => {
  show(failed, { names: live })
  expect(screen.getByRole('link', { name: 'Open lot in Review: Packet A' })).toHaveAttribute(
    'href',
    expect.stringContaining(S.lot(1)),
  )
})

test('a lot since split isn’t', () => {
  show({ ...failed, subject_id: S.lot(2) }, { names: live })
  expect(recovery()).not.toBeNull()
  expect(screen.queryByRole('link', { name: /Open lot in Review/ })).toBeNull()
})

test('a group’s Review link names the row’s own lot, not the group', () => {
  const lots: Props['lots'] = [
    { lotId: S.lot(1), label: 'Packet A', status: LOT_FAILED },
    { lotId: S.lot(2), label: 'Packet B', status: LOT_FAILED },
  ]
  show(failed, { names: live, lots, subject: '2 lots' })
  expect(screen.getByRole('link', { name: 'Open lot in Review: Packet A' })).toBeVisible()
  const listed = within(screen.getByRole('list', { name: 'Lots in Research · Packet A' }))
  expect(listed.getAllByRole('listitem')).toHaveLength(2)
})

test('raw output is offered where it can be read', () => {
  show(failed, { rawOutput: vi.fn() as unknown as Props['rawOutput'] })
  expect(screen.getByRole('button', { name: 'Raw output: Research · Packet A' })).toBeVisible()
})

test('and not where it can’t', () => {
  show(failed)
  expect(screen.queryByRole('button', { name: /Raw output/ })).toBeNull()
})
