import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { SessionLots } from './SessionLots'

test('a group’s lots are listed with where each stands', () => {
  const lots = [
    { lotId: H.lot, label: 'Packet A', status: { kind: 'job' as const, state: 'queued' as const } },
    { lotId: H.otherLot, label: 'Packet B', status: { kind: 'held' as const } },
  ]
  render(<SessionLots lots={lots} paused label="Lots in Research · 2 lots" />)

  expect(screen.getByRole('list', { name: 'Lots in Research · 2 lots' })).toBeVisible()
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^Packet A.*Paused$/),
    expect.stringMatching(/^Packet B.*Waiting on Match$/),
  ])
})
