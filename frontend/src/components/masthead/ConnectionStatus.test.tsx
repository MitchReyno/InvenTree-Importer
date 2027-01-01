import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { ConnectionStatus } from './ConnectionStatus'

type Props = Parameters<typeof ConnectionStatus>[0]

const now = Date.parse('2026-11-06T09:00:00Z')
const target: Props['target'] = {
  state: 'reachable',
  freshness: 'fresh',
  observed_at: '2026-11-06T09:00:00.000Z',
  failure_code: null,
  navigation_url: 'https://inventory.example.test/',
  kind: 'configured',
  label: 'Bench target',
}

function show(props: Partial<Props> = {}) {
  const onOpenChange = vi.fn()
  render(
    <ConnectionStatus
      target={target}
      unavailable={false}
      apiChecked={now}
      now={now}
      health={{ state: 'live', observedAt: now, truncated: false }}
      inventree={<a href="https://inventory.example.test/">Open InvenTree</a>}
      check={<button type="button">Check connection now</button>}
      open={false}
      onOpenChange={onOpenChange}
      {...props}
    />,
  )

  return onOpenChange
}

test('the pill names the server, and opens the menu', async () => {
  const onOpenChange = show()
  expect(screen.getByRole('status')).toHaveTextContent('inventory.example.test')
  expect(screen.queryByRole('link', { name: 'Open InvenTree' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: /Connection status/ }))
  expect(onOpenChange).toHaveBeenCalledWith(true)
})

test.each([
  ['no connection to Intake', { disconnected: true, unavailable: true }, 'No connection to Intake'],
  ['a degraded service', { unavailable: true }, 'Intake service degraded'],
  ['a first read still landing', { target: undefined }, 'Reading connection…'],
] as const)('%s is said in place of the server', (_case, props, words) => {
  show(props)
  expect(screen.getByRole('status')).toHaveTextContent(words)
})

test('the open menu holds the link and the check it was given', () => {
  show({ open: true })
  expect(screen.getByRole('link', { name: 'Open InvenTree' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Check connection now' })).toBeVisible()
})
