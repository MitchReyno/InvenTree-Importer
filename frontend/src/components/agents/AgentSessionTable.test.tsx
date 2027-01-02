import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { S, sessionRow } from '#/test/agent-sessions'
import { sessionPageHref } from '#/navigation/batch-route'
import { AgentSessionTable } from './AgentSessionTable'

const names = {
  title: 'Resistor batch',
  subjects: new Map([
    [S.lot(1), 'Crystal'],
    [S.lot(2), 'LED reel'],
    [S.lot(3), 'Diode reel'],
  ]),
}

test('a lot group’s session is one row naming its lots, with the held lot waiting on Match', () => {
  render(
    <AgentSessionTable
      freshReason={() => undefined}
      caption="Resistor batch"
      names={names}
      rows={[
        sessionRow({
          state: 'running',
          session_state: 'running',
          lots: [
            {
              job_id: S.job(1),
              lot_id: S.lot(1),
              state: 'running',
              membership: 'active',
              held: false,
            },
            {
              job_id: S.job(2),
              lot_id: S.lot(2),
              state: 'running',
              membership: 'active',
              held: true,
            },
            {
              job_id: S.job(3),
              lot_id: S.lot(3),
              state: 'ready',
              membership: 'finished',
              held: false,
            },
          ],
        }),
      ]}
    />,
  )

  expect(screen.getAllByRole('row')).toHaveLength(2)
  expect(screen.getByRole('link', { name: 'Open session: Research · 3 lots' })).toBeVisible()
  const lots = within(screen.getByRole('list', { name: 'Lots in Research · 3 lots' }))
  expect(lots.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    'Crystal⟳Working',
    'LED reel…Waiting on Match',
    'Diode reel✓Done',
  ])
})

test('a session of one lot keeps its lot as its title and lists no lots', () => {
  render(
    <AgentSessionTable
      freshReason={() => undefined}
      caption="Resistor batch"
      names={names}
      rows={[
        sessionRow({
          lots: [
            {
              job_id: S.job(1),
              lot_id: S.lot(1),
              state: 'queued',
              membership: 'active',
              held: false,
            },
          ],
        }),
      ]}
    />,
  )

  expect(screen.getByRole('link', { name: 'Open session: Research · Crystal' })).toBeVisible()
  expect(screen.queryByRole('list', { name: /^Lots in/ })).not.toBeInTheDocument()
})

test('a one-lot group keeps its lot as its title and says when Match holds the lot', () => {
  render(
    <AgentSessionTable
      freshReason={() => undefined}
      caption="Resistor batch"
      names={names}
      rows={[
        sessionRow({
          state: 'running',
          session_state: 'running',
          lots: [
            {
              job_id: S.job(1),
              lot_id: S.lot(1),
              state: 'running',
              membership: 'active',
              held: true,
            },
          ],
        }),
      ]}
    />,
  )

  expect(screen.getByRole('link', { name: 'Open session: Research · Crystal' })).toBeVisible()
  const lots = within(screen.getByRole('list', { name: 'Lots in Research · Crystal' }))
  expect(lots.getByRole('listitem')).toHaveTextContent('Crystal…Waiting on Match')
})

test('a group’s folded attempts link to the lot page that shows them, and name a held slot', () => {
  const earlier = (n: number, job: number, occupies = false) => ({
    attempt_id: S.attempt(n),
    job_id: S.job(job),
    number: 1,
    state: 'cancelled' as const,
    session_state: 'cancelled' as const,
    queued_at: '2026-11-06T00:00:00.000Z',
    occupies_slot: occupies,
  })

  render(
    <AgentSessionTable
      freshReason={() => undefined}
      caption="Resistor batch"
      names={names}
      rows={[
        sessionRow({
          state: 'running',
          session_state: 'running',
          lots: [
            {
              job_id: S.job(1),
              lot_id: S.lot(1),
              state: 'running',
              membership: 'active',
              held: false,
            },
            {
              job_id: S.job(2),
              lot_id: S.lot(2),
              state: 'running',
              membership: 'active',
              held: false,
            },
          ],
          earlier_attempt_count: 4,
          // The earlier native runner's record has no session page to link to.
          earlier_attempts: [
            earlier(11, 1),
            earlier(12, 2, true),
            { ...earlier(13, 2, true), session_state: null },
          ],
        }),
      ]}
    />,
  )

  fireEvent.click(screen.getByText('4 earlier attempts'))
  const attempts = within(screen.getByRole('list', { name: 'Earlier attempts' }))
  expect(attempts.queryAllByRole('link')).toHaveLength(1)
  expect(attempts.getByRole('link', { name: 'Attempt 1' })).toHaveAttribute(
    'href',
    sessionPageHref(S.batch(1), 'research', S.job(2), S.attempt(12)),
  )
  expect(attempts.getAllByRole('listitem')[1]).toHaveTextContent(/still holds its slot/)
  expect(attempts.getAllByRole('listitem')[2]).toHaveTextContent(/still holds its slot/)
  expect(attempts.getAllByRole('listitem')[0]).not.toHaveTextContent(/slot/)
  expect(screen.getByText('1 older attempt is on the session pages of its lots.')).toBeVisible()
})

test('a failed group’s Review link names the lot it opens, not the group', () => {
  render(
    <AgentSessionTable
      freshReason={() => undefined}
      caption="Resistor batch"
      names={{ ...names, liveLots: new Set([S.lot(1), S.lot(2)]) }}
      rows={[
        sessionRow({
          state: 'failed',
          session_state: 'failed',
          lots: [
            {
              job_id: S.job(1),
              lot_id: S.lot(1),
              state: 'failed',
              membership: 'failed',
              held: false,
            },
            {
              job_id: S.job(2),
              lot_id: S.lot(2),
              state: 'failed',
              membership: 'failed',
              held: false,
            },
          ],
        }),
      ]}
    />,
  )

  expect(screen.getByRole('link', { name: 'Open lot in Review: Crystal' })).toBeVisible()
})
