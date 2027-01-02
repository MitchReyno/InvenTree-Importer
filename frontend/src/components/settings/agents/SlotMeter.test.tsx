import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { sessionList } from '#/test/agent-sessions'
import { render } from '#/test/render'
import { SlotMeter } from './SlotMeter'

const list = (slots_in_use: number, queued: number) =>
  sessionList({ totals: { slots_in_use, queued, waiting: 0 } })

test.each([
  [list(3, 1), '3 of 4 in use · 1 queued'],
  [list(2, 0), '2 of 4 in use'],
])('slots in use are counted against the saved limit', (sessions, words) => {
  render(<SlotMeter list={sessions} standing="current" limit={4} limitStanding="current" />)
  expect(screen.getByText(words)).toBeVisible()
  expect(screen.getByRole('link', { name: 'See sessions' })).toHaveAttribute('href', '#agents')
})

test('a failed read says so, and one under way nothing', () => {
  const { container } = render(
    <SlotMeter list={list(3, 1)} standing="unavailable" limit={4} limitStanding="current" />,
  )
  expect(container).toHaveTextContent(/^Slot use unavailable\.$/)
  expect(
    render(<SlotMeter list={undefined} standing="current" limit={4} limitStanding="current" />)
      .container,
  ).toBeEmptyDOMElement()
})

test.each([
  ['updating', 'current', '3 of 4 in use · 1 queuedUpdating…'],
  ['current', 'updating', '3 of 4 in use · 1 queuedUpdating…'],
  ['current', 'unavailable', '3 in use · limit unavailable · 1 queued'],
] as const)('a count read %s against a limit %s says so', (standing, limitStanding, words) => {
  const { container } = render(
    <SlotMeter list={list(3, 1)} standing={standing} limit={4} limitStanding={limitStanding} />,
  )
  expect(container).toHaveTextContent(`${words}See sessions`)
})
