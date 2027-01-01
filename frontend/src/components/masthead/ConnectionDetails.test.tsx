import { screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { validate, type ConnectionStatusDto } from '@invimport/contracts'
import { eventTimeText } from '#/components/ui'
import { setDebugMode } from '#/test/debug-mode'
import { fixtureScope, render } from '#/test/render'
import { ConnectionDetails } from './ConnectionDetails'

type Props = Parameters<typeof ConnectionDetails>[0]
type Target = ConnectionStatusDto['target']

const NOW = Date.parse('2026-11-06T09:00:00Z')

const ago = (seconds: number) => NOW - seconds * 1000

const at = (seconds: number) => new Date(ago(seconds)).toISOString()

function target(extra: Partial<Target> = {}): Target {
  const connection: ConnectionStatusDto = {
    actor_id: fixtureScope.actorId,
    target_id: fixtureScope.targetId,
    target_context_id: fixtureScope.targetContextId,
    target: {
      state: 'reachable',
      freshness: 'fresh',
      observed_at: at(5),
      failure_code: null,
      navigation_url: 'https://inventory.example.test/',
      label: 'Bench target',
      kind: 'configured',
      ...extra,
    },
  }
  validate('ConnectionStatus', connection)

  return connection.target
}

const refused = (extra: Partial<Target> = {}) =>
  target({ state: 'unavailable', failure_code: 'unauthorized', ...extra })

function show(props: Partial<Props> = {}) {
  return render(
    <ConnectionDetails
      target={target()}
      apiUnavailable={false}
      apiChecked={ago(5)}
      now={NOW}
      health={{ state: 'live', observedAt: ago(5), truncated: false }}
      inventree={<a href="https://inventory.example.test/">Open InvenTree</a>}
      check={<button type="button">Check connection now</button>}
      {...props}
    />,
  ).container
}

const fact = (term: string) =>
  screen.getByText(term, { selector: 'dt' }).nextElementSibling!.textContent

beforeEach(() => setDebugMode(true))
afterEach(() => setDebugMode(false))

test('the menu names the server and its version, and holds its actions', () => {
  const shown = show({ target: target({ version: '1.4.2' }) })
  const checked = eventTimeText(at(5), NOW)!
  expect(fact('Last check')).toBe(checked)
  expect(fact('InvenTree server')).toBe('inventory.example.test')
  expect(shown).toHaveTextContent(`Last API read: ${checked}`)
  expect(shown).toHaveTextContent('Fresh target observation · reachable')
  expect(shown).not.toHaveTextContent('Approvals')
  expect(fact('Host')).toBe('inventory.example.test')
  expect(fact('Version')).toBe('InvenTree 1.4.2')
  const actions = within(screen.getByRole('navigation', { name: 'Server' }))
  expect(actions.getByRole('link', { name: 'Open InvenTree' })).toBeVisible()
  expect(actions.getByRole('button', { name: 'Check connection now' })).toBeVisible()
  expect(actions.getByRole('link', { name: 'Server settings' })).toHaveAttribute(
    'href',
    '#settings/inventree',
  )
})

test('with no safe address the server goes by its label', () => {
  show({ target: target({ navigation_url: null }) })
  expect(fact('Host')).toBe('Bench target')
  expect(screen.queryByText('Version', { selector: 'dt' })).toBeNull()
})

test('nothing is claimed of a server no read has described', () => {
  const shown = show({ target: undefined, apiChecked: 0 })
  expect(fact('Last check')).toBe('Not yet checked')
  for (const words of [
    'Application API not yet observed',
    'Last API read: Not yet checked',
    'Target not yet observed · unknown',
    'No configured target label',
  ]) {
    expect(shown).toHaveTextContent(words)
  }
})

test.each<[Target['credential_source'], RegExp]>([
  ['saved', /the token saved in Settings › InvenTree\. Replace it there\./],
  ['environment', /the read token from the server’s environment\./],
  [undefined, /^InvenTree refused the read token\.$/],
])('a refused %s token says which to fix', (source, words) => {
  show({ target: refused({ credential_source: source }) })
  expect(screen.getByText(words)).toBeVisible()
})

test.each<[string, Partial<Props>]>([
  ['an old check', { target: refused({ observed_at: at(3600) }) }],
  ['an unreachable service', { target: refused(), apiUnavailable: true }],
  ['another failure', { target: target({ state: 'unavailable', failure_code: 'timeout' }) }],
])('%s says nothing of the token', (_case, props) => {
  show(props)
  expect(screen.queryByText(/^InvenTree refused/)).toBeNull()
})

test('where approvals write is said once the server reports it', () => {
  show({ target: target({ writes: 'designated_server', write_label: 'Workshop' }) })
  expect(screen.getByText('Approvals add records to Workshop.')).toBeVisible()
})

test.each<[string, Partial<Props>, string]>([
  ['fresh', {}, 'Application API read available'],
  ['old', { apiChecked: ago(3600) }, 'Application API observation stale'],
  ['failed', { apiUnavailable: true }, 'Application API unavailable'],
  ['failed', { apiUnavailable: true }, 'Current status unknown'],
])('a %s API read reads as it stands', (_case, props, words) => {
  expect(show(props)).toHaveTextContent(words)
})

test.each<[Props['health'], string, string]>([
  [
    { state: 'live', observedAt: ago(5), truncated: false },
    'Live updates connected',
    `Fresh · ${eventTimeText(at(5), NOW)}`,
  ],
  [
    { state: 'live', observedAt: ago(120), truncated: false },
    'Live-update observation stale; awaiting transport confirmation',
    'Stale',
  ],
  [
    { state: 'live', observedAt: null, truncated: false },
    'Live-update health unknown; no frame observation',
    'Unknown · Not yet observed',
  ],
  [{ state: 'connecting', observedAt: null, truncated: false }, 'Connecting live', 'Unknown'],
  [{ state: 'polling', observedAt: null, truncated: false }, 'polling saved state', 'Unknown'],
  [
    { state: 'update_required', observedAt: null, truncated: false },
    'Application update required',
    'Unknown',
  ],
])('live updates %j are told apart', (health, words, freshness) => {
  const shown = show({ health })
  expect(shown).toHaveTextContent(words)
  expect(shown).toHaveTextContent(`Transport observation: ${freshness}`)
  expect(shown).not.toHaveTextContent('coverage partial')
})

test('partial coverage and the target’s failure are in the diagnostics', () => {
  const shown = show({
    target: target({ state: 'unavailable', failure_code: 'http_error', observed_at: at(3600) }),
    health: { state: 'live', observedAt: ago(5), truncated: true },
  })
  expect(shown).toHaveTextContent('update coverage partial; polling remains enabled')
  expect(shown).toHaveTextContent('Stale target observation · unavailable · http error')
})

test('the diagnostics are for debug mode only', () => {
  setDebugMode(false)
  const shown = show()
  expect(shown).not.toHaveTextContent('Transport observation')
  expect(fact('Host')).toBe('inventory.example.test')
})
