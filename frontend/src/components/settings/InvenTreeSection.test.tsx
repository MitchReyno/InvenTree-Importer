import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { validate, type ConnectionStatusDto } from '@invimport/contracts'
import { HeaderObservationsProvider } from '#/context'
import type { HeaderClient } from '#/header/types'
import { headerRead } from '#/test/header-work'
import { fixtureScope, render } from '#/test/render'
import { InvenTreeSection } from './InvenTreeSection'

type Target = ConnectionStatusDto['target']

const CHECKED = new Date()

/** The section under the header's own connection read, which it shares. */
async function show(extra: Partial<Target> = {}, fails = false) {
  const connection: ConnectionStatusDto = {
    actor_id: fixtureScope.actorId,
    target_id: fixtureScope.targetId,
    target_context_id: fixtureScope.targetContextId,
    target: {
      state: 'reachable',
      freshness: 'fresh',
      observed_at: CHECKED.toISOString(),
      failure_code: null,
      navigation_url: 'https://inventory.example.test/',
      label: 'Bench target',
      kind: 'configured',
      ...extra,
    },
  }
  validate('ConnectionStatus', connection)
  const client = {
    connection: async () => {
      if (fails) {
        throw new Error('down')
      }

      return connection
    },
    work: async () =>
      headerRead({
        actor_id: fixtureScope.actorId,
        target_id: fixtureScope.targetId,
        target_context_id: fixtureScope.targetContextId,
        observed_at: CHECKED.toISOString(),
        work: [],
        active_sessions: [],
        paused_batches: [],
        paused_truncated: false,
        work_truncated: false,
        sessions_truncated: false,
        batch_steps: [],
      }),
  } as unknown as HeaderClient
  render(
    <HeaderObservationsProvider client={client}>
      <InvenTreeSection />
    </HeaderObservationsProvider>,
  )
  await screen.findByText(fails ? 'Current status unknown' : (connection.target.label ?? 'x'))
}

const fact = (term: string) =>
  screen.getByText(term, { selector: 'dt' }).nextElementSibling!.textContent

test('the server is named, with its last check and a link that opens apart', async () => {
  await show()
  expect(fact('Name')).toBe('Bench target')
  expect(fact('Last check')).toBe(
    CHECKED.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  )
  const link = screen.getByRole('link', { name: 'Open InvenTree' })
  expect(link).toHaveAttribute('href', 'https://inventory.example.test/')
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  expect(screen.queryByText(/^Approvals/)).toBeNull()
})

test('a server with no safe address or check yet says so', async () => {
  await show({
    state: 'unknown',
    freshness: 'unobserved',
    observed_at: null,
    navigation_url: null,
    kind: 'configured',
  })
  expect(screen.getByText('Open InvenTree unavailable')).toBeVisible()
  expect(screen.queryByRole('link')).toBeNull()
  expect(fact('Last check')).toBe('Not yet checked')
})

test('where approvals write, and as whom, is said for a designated server', async () => {
  await show({
    writes: 'designated_server',
    write_label: 'Workshop',
    writer_username: 'bench',
  })
  expect(screen.getByText('Approvals add records to Workshop.')).toBeVisible()
  expect(screen.getByText('Approvals write to this server as bench.')).toBeVisible()
})

test('a read-only server names no writer', async () => {
  await show({ writes: 'none' })
  expect(screen.getByText(/this InvenTree is read-only/)).toBeVisible()
  expect(screen.queryByText(/^Approvals write to this server as/)).toBeNull()
})

// TODO(#1254): the Name row still says no target is configured.
test('a failed read leaves the server’s status unknown', async () => {
  await show({}, true)
  expect(fact('InvenTree server')).toBe('Current status unknown')
})
