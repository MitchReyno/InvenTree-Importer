import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'
import { LIVE_PROTOCOL, type AgentReadinessDto } from '@invimport/contracts'
import { liveChanged, liveReady } from '@invimport/contracts/testing'
import App from './App'
import {
  appServer,
  batchId,
  editedRead,
  FakeSocket,
  fakeSockets,
  fixture,
  warmUpBatchRoute,
} from './test/app-feature'
import { fail } from './test/fake-intake'
import { render } from './test/render'

beforeAll(async () => {
  await warmUpBatchRoute()
})

afterEach(() => {
  sessionStorage.clear()
  history.replaceState(null, '', location.pathname + location.search)
})

const noProvider: AgentReadinessDto = {
  state: 'no_provider_can_run',
  reasons: { claude: 'refused', codex: 'off' },
}
const defaultRefused: AgentReadinessDto = {
  state: 'default_cannot_run',
  provider: 'claude',
  reason: 'turn_refused',
}

/** Opens the App on the batch list or on the shared batch and waits for that page. */
async function open(page: 'batches' | 'batch') {
  fakeSockets()
  if (page === 'batch') {
    location.hash = batchId
  }
  render(<App />)
  const heading = page === 'batch' ? fixture.title : 'Batches'
  await screen.findByRole('heading', { name: heading })
}

function stripText(pattern: RegExp) {
  return screen.findByText(pattern)
}

describe('the agent readiness strip in the app shell', () => {
  test.each(['batches', 'batch'] as const)(
    'on the %s page, says no provider can run agents and links to the Providers settings',
    async (page) => {
      appServer().on('GET /api/v1/agents/readiness', () => noProvider)
      await open(page)

      const headline = await stripText(/No provider can run agents\./)
      const strip = headline.closest('[role="alert"]') as HTMLElement
      expect(strip).toHaveTextContent('Claude’s credential was refused, and Codex is off.')
      expect(within(strip).getByRole('link', { name: 'Fix in Settings › Agents' })).toHaveAttribute(
        'href',
        '#settings/agents/providers',
      )
      // Under the masthead, above the page.
      const masthead = screen.getAllByRole('banner')[0]!
      expect(masthead.compareDocumentPosition(strip)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
      const main = screen.getByRole('main')
      expect(main.firstElementChild).toBe(strip)
    },
  )

  test.each(['batches', 'batch'] as const)(
    'on the %s page, says the default provider can’t run and Default steps will fail',
    async (page) => {
      appServer().on('GET /api/v1/agents/readiness', () => defaultRefused)
      await open(page)

      const headline = await stripText(/Claude, the default provider, can’t run agents\./)
      expect(headline.closest('[role="alert"]')).toHaveTextContent(
        'Its last session couldn’t sign in. Steps set to Default will fail.',
      )
    },
  )

  /** Opens the batch with the no-provider warning showing and the live socket connected. */
  async function openWithWarning(server: ReturnType<typeof appServer>) {
    await open('batch')
    await stripText(/No provider can run agents\./)

    const reads = () =>
      server.intake.requests.filter((request) => request.path === '/api/v1/agents/readiness').length

    const socket = FakeSocket.opened.at(-1)!
    const beforeReady = reads()
    socket.open()
    socket.receive(liveReady([fixture], { history_id: server.history }))
    // Connecting reads readiness again; that read still finds no provider.
    await waitFor(() => expect(reads()).toBeGreaterThan(beforeReady))
    await stripText(/No provider can run agents\./)
    return { socket, reads }
  }

  test('a readiness read the server fails takes the strip away', async () => {
    let failing = false
    // The intake error handler's answer to an unexpected failure (`api/server.ts`).
    const server = appServer().on('GET /api/v1/agents/readiness', () =>
      failing ? fail(500, 'internal_error', 'none') : noProvider,
    )
    const { socket, reads } = await openWithWarning(server)
    const before = reads()

    failing = true
    socket.receive({ type: 'agent_settings', protocol: LIVE_PROTOCOL, revision: '2' })

    await waitFor(() => expect(reads()).toBe(before + 1))
    await waitFor(() => expect(screen.queryByText(/No provider can run agents/)).toBeNull())
  })

  test('a save in another tab clears the strip when its frame arrives, before the next poll', async () => {
    let answer: AgentReadinessDto = noProvider
    const server = appServer().on('GET /api/v1/agents/readiness', () => answer)
    const { socket, reads } = await openWithWarning(server)
    const before = reads()

    answer = { state: 'ready' }
    socket.receive({ type: 'agent_settings', protocol: LIVE_PROTOCOL, revision: '2' })

    await waitFor(() => expect(reads()).toBe(before + 1))
    await waitFor(() => expect(screen.queryByText(/No provider can run agents/)).toBeNull())
  })

  test('a batch’s own update starts no readiness read', async () => {
    const server = appServer().on('GET /api/v1/agents/readiness', () => noProvider)
    const { socket, reads } = await openWithWarning(server)
    const before = reads()

    const otherReads = () => server.intake.requests.length - reads()

    const otherBefore = otherReads()

    // Another client edits the batch.
    server.batch = editedRead(server.batch, (read) => ({ ...read, title: 'Edited elsewhere' }))
    socket.receive(liveChanged(server.batch, ['capture']))

    await screen.findByRole('heading', { name: 'Edited elsewhere' })
    expect(otherReads()).toBeGreaterThan(otherBefore)
    expect(reads()).toBe(before)
  })
})
