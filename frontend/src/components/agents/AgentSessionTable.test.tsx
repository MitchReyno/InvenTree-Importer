import { render, screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { S, sessionRow } from '#/test/agent-sessions'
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
