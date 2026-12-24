import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { SourceSession } from '#/processing/source'
import { render } from '#/test/render'
import { retainedFailure } from '#/test/session-failure'
import { H } from '#/test/session-history'
import { SessionRowItem, type RowRecovery } from './SessionRowItem'

type Props = Parameters<typeof SessionRowItem>[0]

const working: SourceSession = {
  jobId: H.job,
  step: 'research',
  subject: 'Packet A',
  lotId: H.lot,
  state: 'running',
  status: 'Reading the datasheet',
  attemptId: H.attempt,
}
const failed: SourceSession = { ...working, state: 'failed', status: null }

function show(session: SourceSession, props: Partial<Props> = {}) {
  const onOpen = vi.fn()
  render(
    <ul>
      <SessionRowItem session={session} paused={false} onOpen={onOpen} {...props} />
    </ul>,
  )

  return onOpen
}

const row = () => screen.getByRole('button', { name: 'Open session: Research · Packet A' })

const recovery = () => screen.queryByRole('group', { name: 'Recover Research · Packet A' })

const cause = () => screen.queryAllByText(/the cause wasn’t recorded/)

test('a row opens its session, described by its state and latest status', async () => {
  const onOpen = show(working, { pageHref: '#page', recovery: {} })
  expect(row()).toHaveAccessibleDescription(/^Working.* Reading the datasheet$/)
  await userEvent.click(row())
  expect(onOpen.mock.calls).toEqual([[H.job, { attemptId: H.attempt, href: '#page' }]])
  expect(
    screen.getByRole('link', { name: 'Open full session: Research · Packet A' }),
  ).toHaveAttribute('href', '#page')
  // Nothing to recover, though the page could.
  expect(recovery()).toBeNull()
})

test('one with no page or status yet has neither', () => {
  show({ ...working, state: 'queued', status: null })
  expect(row()).toHaveAccessibleDescription('Queued')
  expect(screen.queryByRole('link')).toBeNull()
})

test('a queued row in a paused batch reads as paused', () => {
  show({ ...working, state: 'queued', status: null }, { paused: true })
  expect(row()).toHaveAccessibleDescription('Paused')
})

test('a failed session says why in place of its status, and can be recovered', async () => {
  const run = vi.fn()
  show(
    { ...failed, status: 'Reading the datasheet' },
    { recovery: { startFresh: { run }, lotHref: '#lot' } },
  )
  expect(screen.queryByText('Reading the datasheet')).toBeNull()
  expect(cause()).toHaveLength(1)
  const actions = within(recovery()!)
  expect(actions.getByRole('link', { name: 'Open lot in Review: Packet A' })).toHaveAttribute(
    'href',
    '#lot',
  )
  await userEvent.click(actions.getByRole('button', { name: 'Start fresh' }))
  expect(run).toHaveBeenCalledOnce()

  const details = actions.getByRole('button', { name: 'Failure details' })
  expect(details).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(details)
  expect(details).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('region', { name: 'Session failure' })).toBeVisible()
})

test('a session that can’t be started again says why', async () => {
  const run = vi.fn()
  show(failed, { recovery: { startFresh: { run, reason: 'The batch is archived.' } } })
  const start = screen.getByRole('button', { name: 'Start fresh' })
  expect(start).toHaveAccessibleDescription('The batch is archived.')
  await userEvent.click(start)
  expect(run).not.toHaveBeenCalled()
})

test('only what can be done is offered', () => {
  show(failed, { recovery: {} })
  expect(
    within(recovery()!)
      .getAllByRole('button')
      .map((each) => each.textContent),
  ).toEqual(['Failure details'])
  expect(within(recovery()!).queryByRole('link')).toBeNull()
})

test('raw output is offered where it can be read', () => {
  show(failed, { recovery: { rawOutput: vi.fn() as unknown as RowRecovery['rawOutput'] } })
  expect(screen.getByRole('button', { name: 'Raw output: Research · Packet A' })).toBeVisible()
})

test('a cause not read yet has no details to open', () => {
  show({ ...failed, failureUnread: true }, { recovery: {} })
  expect(screen.getByText(/its cause shows on the full session page/)).toBeVisible()
  expect(within(recovery()!).queryByRole('button', { name: 'Failure details' })).toBeNull()
})

test('a cancelled session keeps the failure it had, with nothing to recover', () => {
  const failure = retainedFailure({ recovery: 'Sign in again.' })
  show({ ...failed, state: 'cancelled', status: 'Reading', failure }, { recovery: {} })
  expect(screen.getByRole('button', { name: 'What to do' })).toBeVisible()
  expect(screen.queryByText('Reading')).toBeNull()
  expect(recovery()).toBeNull()
})

test('a group lists its lots, and its Review link names the row’s own', () => {
  const status = { kind: 'job', state: 'failed', sessionState: 'failed' } as const
  show(
    {
      ...failed,
      subject: '2 lots',
      lots: [
        { lotId: H.otherLot, label: 'Packet B', status },
        { lotId: H.lot, label: 'Packet A', status },
      ],
    },
    { recovery: { lotHref: '#lot' } },
  )
  const lots = within(screen.getByRole('list', { name: 'Lots in Research · 2 lots' }))
  expect(lots.getAllByRole('listitem')).toHaveLength(2)
  expect(screen.getByRole('link', { name: 'Open lot in Review: Packet A' })).toBeVisible()
})

test('earlier attempts are folded under the row', () => {
  show({ ...working, earlier: { count: 2, attempts: [] } })
  expect(screen.getByText(/^2 earlier attempts/)).toBeVisible()
})
