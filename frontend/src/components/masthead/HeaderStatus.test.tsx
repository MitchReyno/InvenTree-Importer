import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { focusManager, useQuery, useQueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { setDebugMode } from '#/test/debug-mode'
import type { BatchAttentionDto, ConnectionStatusDto, HeaderWorkDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { render, fixtureScope } from '#/test/render'
import { stubPhoneViewport } from '#/test/viewport'
import { headerRead, importRun, settledMatchWork, type ImportRun } from '#/test/header-work'
import { freshReads } from '#/queries/fresh-reads'
import { deferred } from '#/test/deferred'
import { serverQueryKey } from '#/queries/scope'
import { createServerQueryClient } from '#/queries/client'
import { pushLine } from '#/test/pushed-line'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { eventTimeText } from '#/components/ui'
import { IntakeConnectionProvider } from '#/context'
import { HeaderStatus } from './HeaderStatus'
import { LiveUpdates } from '#/components/operations/LiveUpdates'
import { LIVE_PROTOCOL } from '@invimport/contracts'
import type { HeaderClient } from '#/header/types'
import {
  type ApiClients,
  HeaderObservationsProvider,
  RetainedPollIntervalContext,
  UpdateHealthContext,
} from '#/context'
import { HEADER_FRESH_MS, OCCUPANCY_VERIFY_MS } from '#/header/observations'
import { useHeaderObservations } from '#/header/useHeaderObservations'

const scope = {
  actor_id: fixtureScope.actorId,
  target_id: fixtureScope.targetId,
  target_context_id: fixtureScope.targetContextId,
}
const batchId = '10000000-0000-4000-8000-000000000001'
const otherBatch = '10000000-0000-4000-8000-000000000002'
const id = '20000000-0000-4000-8000-000000000002'

function connection(): ConnectionStatusDto {
  return {
    ...scope,
    target: {
      state: 'unavailable',
      freshness: 'fresh',
      observed_at: new Date().toISOString(),
      failure_code: 'timeout',
      navigation_url: 'https://inventory.example.test/',
      kind: 'configured',
      label: 'Bench target',
    },
  }
}

test('Check connection now sends one check, shows it running, and a refused token in the menu', async () => {
  const user = userEvent.setup()
  const api = client()
  let settle: ((value: ConnectionStatusDto) => void) | undefined
  api.checkConnection = vi.fn(
    () =>
      new Promise<ConnectionStatusDto>((resolve) => {
        settle = resolve
      }),
  )
  render(<HeaderStatus client={api} batchId={batchId} />)
  await screen.findByText('InvenTree unreachable')
  await user.click(screen.getByRole('button', { name: 'Connection status' }))
  const panel = screen.getByRole('dialog', { name: 'Connection details' })
  await user.click(within(panel).getByRole('button', { name: 'Check connection now' }))
  const running = within(panel).getByRole('button', { name: 'Checking…' })
  expect(running).toHaveAttribute('aria-disabled', 'true')
  await user.click(running)
  expect(api.checkConnection).toHaveBeenCalledTimes(1)
  const refused = connection()
  settle?.({
    ...refused,
    target: { ...refused.target, failure_code: 'unauthorized', credential_source: 'saved' },
  })
  // The advice names the token that was refused: here the one saved in Settings.
  expect(await within(panel).findByText(/refused the token saved in Settings/)).toBeVisible()
  expect(screen.getAllByText('InvenTree refused the token').length).toBeGreaterThan(0)
})

function work(): HeaderWorkDto {
  return {
    ...scope,
    observed_at: new Date().toISOString(),
    work: [],
    active_sessions: [],
    paused_batches: [],
    paused_truncated: false,
    work_truncated: false,
    sessions_truncated: false,
    batch_steps: [],
  }
}

function client(): HeaderClient {
  return {
    connection: vi.fn(async () => connection()),
    checkConnection: vi.fn(async () => connection()),
    work: vi.fn(async () => work()),
    replaceInventoryCredential: vi.fn(),
    revertInventoryCredential: vi.fn(),
  }
}

afterEach(() => {
  vi.useRealTimers()
  setDebugMode(false)
})

/** The API and transport diagnostics show only in debug mode. */
function showDetails(panel: HTMLElement) {
  void panel
  setDebugMode(true)
}

test('healthy live transport never implies target reachability and Open InvenTree sits only in the server menu', async () => {
  const user = userEvent.setup()
  render(
    <UpdateHealthContext.Provider
      value={{ state: 'live', observedAt: Date.now(), truncated: false }}
    >
      <HeaderStatus client={client()} batchId={batchId} />
    </UpdateHealthContext.Provider>,
  )
  await screen.findByText('InvenTree unreachable')
  const trigger = screen.getByRole('button', { name: 'Connection status' })
  // The bar has no separate Open InvenTree button.
  expect(screen.queryByRole('link', { name: 'Open InvenTree' })).toBeNull()
  await user.click(trigger)
  const panel = screen.getByRole('dialog', { name: 'Connection details' })
  const link = within(panel).getByRole('link', { name: 'Open InvenTree' })
  expect(link).toHaveAttribute('href', 'https://inventory.example.test/')
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  // With debug mode off, the panel shows no transport observation or raw failure code.
  expect(panel).not.toHaveTextContent('Live updates connected')
  expect(panel).not.toHaveTextContent('timeout')
  showDetails(panel)
  expect(panel).toHaveTextContent('Live updates connected')
  expect(screen.getByText(/Fresh target observation/)).toBeVisible()
  expect(screen.getByText(/timeout/)).toBeVisible()
})

test('failed activity reads stay unavailable and a missing target URL has no invented link', async () => {
  const api = client()
  vi.mocked(api.work).mockRejectedValue(new Error('offline'))
  vi.mocked(api.connection).mockResolvedValue({
    ...connection(),
    target: {
      ...connection().target,
      state: 'unconfigured',
      observed_at: null,
      freshness: 'unobserved',
      navigation_url: null,
    },
  })
  const user = userEvent.setup()
  render(<HeaderStatus client={api} batchId={batchId} />)
  await screen.findByText('Status unavailable')
  expect(screen.queryByText(/no agents working/)).toBeNull()
  // At phone width a short drawn word keeps the control from going blank.
  expect(
    screen.getByRole('button', { name: 'Workflow activity' }).querySelector('[data-short]'),
  ).toHaveAttribute('data-short', 'Unavailable')
  await user.click(screen.getByRole('button', { name: 'Connection status' }))
  const panel = screen.getByRole('dialog', { name: 'Connection details' })
  expect(within(panel).queryByRole('link', { name: 'Open InvenTree' })).toBeNull()
  expect(within(panel).getByText(/Open InvenTree unavailable/)).toBeVisible()
})

test('local expiry and visibility recomputation mark an old successful observation stale', async () => {
  const user = userEvent.setup()
  const api = client()
  const old = new Date(Date.now() - 61_000).toISOString()
  vi.mocked(api.connection).mockResolvedValue({
    ...connection(),
    target: { ...connection().target, state: 'reachable', observed_at: old },
  })
  render(<HeaderStatus client={api} />)
  await screen.findByText('InvenTree status stale')
  await user.click(screen.getByRole('button', { name: 'Connection status' }))
  expect(screen.getByRole('dialog', { name: 'Connection details' })).toHaveTextContent(
    `Last check${eventTimeText(old, Date.now())}`,
  )
  fireEvent(document, new Event('visibilitychange'))
  await waitFor(() => expect(api.connection).toHaveBeenCalledTimes(2))
})

test('current batch work, retained steps and logically cancelled occupied agents remain visible with partial coverage', async () => {
  const user = userEvent.setup()
  const api = client()
  vi.mocked(api.work).mockResolvedValue({
    ...work(),
    work: [
      {
        kind: 'processing',
        id,
        batch_id: batchId,
        attempt_id: id,
        stage: 'research',
        state: 'running',
        input_current: true,
        blocked_code: null,
        steps: [{ stage: 'research', state: 'running' }],
        steps_complete: false,
      },
    ],
    active_sessions: [
      {
        attempt_id: id,
        batch_id: batchId,
        job_id: id,
        stage: 'research',
        state: 'cancelled',
        selection: { provider: 'codex', authentication: 'subscription', model: 'fixture-model' },
        actual_model: null,
        progress: 'responding',
        occupies_lane: true,
        session_state: null,
        latest_status: null,
        current: true,
      },
    ],
    paused_batches: [],
    paused_truncated: false,
    work_truncated: true,
    sessions_truncated: true,
  })
  render(
    <>
      <input aria-label="Neighbour draft" defaultValue="Keep this exact input" />
      <HeaderStatus client={api} batchId={batchId} />
    </>,
  )
  // The cancelled session still holds a slot, but the work list is cut: it cannot say more.
  await screen.findByText('Status incomplete')
  await user.click(screen.getByRole('button', { name: 'Workflow activity' }))
  const panel = screen.getByRole('dialog', { name: 'Workflow details' })
  expect(panel).toHaveTextContent('Current batch')
  expect(panel).toHaveTextContent('logical state Not started')
  expect(panel).toHaveTextContent('Physical lane occupied')
  expect(panel).toHaveTextContent('Fine-grained step coverage is incomplete')
  expect(panel).toHaveTextContent('Active-session coverage is partial')
  expect(screen.queryByText('No active agents')).toBeNull()
  expect(screen.getByRole('link', { name: 'Agent sessions' })).toHaveAttribute('href', '#agents')
  await user.keyboard('{Escape}')
  expect(screen.getByRole('textbox', { name: 'Neighbour draft' })).toHaveValue(
    'Keep this exact input',
  )
  expect(screen.getByRole('button', { name: 'Workflow activity' })).toHaveFocus()
})

test('scope-mismatched responses cannot supply a target URL or an idle claim', async () => {
  const api = client()
  vi.mocked(api.connection).mockResolvedValue({ ...connection(), target_context_id: id })
  vi.mocked(api.work).mockResolvedValue({ ...work(), target_context_id: id })
  const user = userEvent.setup()
  render(<HeaderStatus client={api} />)
  await screen.findByText('Status unavailable')
  await user.click(screen.getByRole('button', { name: 'Connection status' }))
  expect(screen.getByRole('dialog', { name: 'Connection details' })).toHaveTextContent(
    'Open InvenTree unavailable',
  )
  expect(screen.queryByRole('link', { name: 'Open InvenTree' })).toBeNull()
  expect(screen.queryByText(/no agents working/)).toBeNull()
})

test('healthy sockets retain foreground target polling and local expiry while a later read is pending', async () => {
  vi.useFakeTimers()
  const api = client()
  const initial = {
    ...connection(),
    target: { ...connection().target, state: 'reachable' as const },
  }
  vi.mocked(api.connection)
    .mockResolvedValueOnce(initial)
    .mockImplementation(() => new Promise(() => undefined))
  render(
    <UpdateHealthContext.Provider
      value={{ state: 'live', observedAt: Date.now(), truncated: false }}
    >
      <HeaderStatus client={api} />
    </UpdateHealthContext.Provider>,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  const connectedLabel = screen.getByText('inventory.example.test')
  expect(connectedLabel).toBeVisible()
  expect(connectedLabel.previousElementSibling).toHaveAttribute('data-tone', 'ok')
  // At phone width the full text stays for assistive tech; only a short word is drawn.
  expect(connectedLabel).toHaveAttribute('data-compact', 'visually-hidden')
  expect(connectedLabel.nextElementSibling).toHaveAttribute('aria-hidden', 'true')
  expect(connectedLabel.nextElementSibling).toHaveAttribute('data-short', 'inventory.example.test')
  expect(
    screen.getByRole('button', { name: 'Workflow activity' }).querySelector('[data-compact]'),
  ).toHaveAttribute('data-compact', 'visually-hidden')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_100)
  })
  expect(api.connection).toHaveBeenCalledTimes(2)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_100)
  })
  const staleLabel = screen.getByText('InvenTree status stale')
  expect(staleLabel).toBeVisible()
  expect(staleLabel.previousElementSibling).toHaveAttribute('data-tone', 'warn')
})

test('tab-level rerenders preserve the draft and the same scoped query subscriptions', async () => {
  const user = userEvent.setup()
  const api = client()

  const element = (tab: string) => (
    <>
      <input aria-label="Unsaved draft" defaultValue="Original" />
      <span>{tab}</span>
      <HeaderStatus client={api} batchId={batchId} />
    </>
  )

  const view = render(element('Capture'))
  await screen.findByText('InvenTree unreachable')
  const draft = screen.getByRole('textbox', { name: 'Unsaved draft' })
  await user.type(draft, ' plus unsaved input')
  view.rerender(element('Review'))
  expect(screen.getByRole('textbox', { name: 'Unsaved draft' })).toBe(draft)
  expect(draft).toHaveValue('Original plus unsaved input')
  expect(api.connection).toHaveBeenCalledOnce()
  expect(api.work).toHaveBeenCalledOnce()
})

test('workflow retains original-run navigation and shared observers deduplicate reads', async () => {
  const user = userEvent.setup()
  const api = client()
  vi.mocked(api.work).mockResolvedValue({
    ...work(),
    work: [importRun({ id, batch_id: batchId, state: 'recovery_required' })],
  })
  render(
    <>
      <HeaderStatus client={api} />
      <HeaderStatus client={api} />
    </>,
  )
  // Outside a batch a failed run is not named: other batches' settled failures are not read.
  await screen.findAllByText('Agent activity')
  expect(api.connection).toHaveBeenCalledOnce()
  expect(api.work).toHaveBeenCalledOnce()
  await user.click(screen.getAllByRole('button', { name: 'Workflow activity' })[0])
  expect(screen.getByRole('link', { name: 'Open original run' })).toHaveAttribute(
    'href',
    `#${batchId}/changes/added/${id}`,
  )
  expect(screen.queryByRole('button', { name: /retry|resume|apply|cancel/i })).toBeNull()
})

test('a late previous-context response cannot replace the current scoped header', async () => {
  const oldApi = client()

  let resolveOld: (value: ConnectionStatusDto) => void = () => {
    throw new Error('old_read_not_started')
  }

  vi.mocked(oldApi.connection).mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveOld = resolve
      }),
  )
  const nextScope = { ...fixtureScope, targetContextId: id }
  const nextApi = client()
  vi.mocked(nextApi.connection).mockResolvedValue({
    ...connection(),
    target_context_id: id,
    target: { ...connection().target, navigation_url: 'https://new-target.example.test/' },
  })
  vi.mocked(nextApi.work).mockResolvedValue({ ...work(), target_context_id: id })
  const view = render(
    <ServerStateProvider key="old" scope={fixtureScope}>
      <HeaderStatus client={oldApi} />
    </ServerStateProvider>,
  )
  await waitFor(() => expect(oldApi.connection).toHaveBeenCalledOnce())
  view.rerender(
    <ServerStateProvider key="new" scope={nextScope}>
      <HeaderStatus client={nextApi} />
    </ServerStateProvider>,
  )
  await waitFor(() => expect(nextApi.connection).toHaveBeenCalled())
  fireEvent.click(screen.getByRole('button', { name: 'Connection status' }))
  await waitFor(() =>
    expect(screen.getByRole('link', { name: 'Open InvenTree' })).toHaveAttribute(
      'href',
      'https://new-target.example.test/',
    ),
  )
  await act(async () => {
    resolveOld(connection())
  })
  expect(screen.getByRole('link', { name: 'Open InvenTree' })).toHaveAttribute(
    'href',
    'https://new-target.example.test/',
  )
})

test('current-batch work takes priority over another running batch without losing the global details', async () => {
  const api = client()
  const other = '30000000-0000-4000-8000-000000000003'
  const processing = {
    kind: 'processing' as const,
    id,
    batch_id: other,
    attempt_id: id,
    stage: 'images' as const,
    state: 'running' as const,
    input_current: true,
    blocked_code: null,
    steps: [{ stage: 'images' as const, state: 'running' as const }],
    steps_complete: false,
  }
  vi.mocked(api.work).mockResolvedValue({
    ...work(),
    work: [
      processing,
      {
        ...processing,
        id: other,
        batch_id: batchId,
        attempt_id: other,
        stage: 'research',
        state: 'waiting_for_user',
        steps: [{ stage: 'research', state: 'waiting_for_user' }],
      },
    ],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)
  await screen.findByText('Research waiting for you · 1')
  await userEvent.setup().click(screen.getByRole('button', { name: 'Workflow activity' }))
  expect(screen.getByRole('dialog')).toHaveTextContent('images · Working')
  expect(screen.getByRole('dialog')).toHaveTextContent('research · Waiting for you')
})

test('foreground clock reconciliation cannot report an old live transport as connected', async () => {
  vi.useFakeTimers()
  const observedAt = Date.now()
  const api = client()
  render(
    <UpdateHealthContext.Provider value={{ state: 'live', observedAt, truncated: false }}>
      <HeaderStatus client={api} />
    </UpdateHealthContext.Provider>,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  fireEvent.click(screen.getByRole('button', { name: 'Connection status' }))
  showDetails(screen.getByRole('dialog', { name: 'Connection details' }))
  expect(screen.getByText('Live updates connected')).toBeVisible()
  vi.setSystemTime(observedAt + 31_000)
  await act(async () => {
    fireEvent.focus(window)
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(screen.queryByText('Live updates connected')).toBeNull()
  expect(screen.getByText(/Live-update observation stale/)).toBeVisible()
  expect(screen.getByText('Application API read available')).toBeVisible()
  expect(screen.getByText(/Fresh target observation/)).toBeVisible()
})

test('live transport without a retained frame observation remains unknown', async () => {
  render(
    <UpdateHealthContext.Provider value={{ state: 'live', observedAt: null, truncated: false }}>
      <HeaderStatus client={client()} />
    </UpdateHealthContext.Provider>,
  )
  await screen.findByText('InvenTree unreachable')
  await userEvent.setup().click(screen.getByRole('button', { name: 'Connection status' }))
  showDetails(screen.getByRole('dialog', { name: 'Connection details' }))
  expect(screen.getByText(/Live-update health unknown/)).toBeVisible()
  expect(screen.queryByText('Live updates connected')).toBeNull()
})

test('a session shows its latest status line, and a waiting session holds no slot', async () => {
  const user = userEvent.setup()
  const api = client()
  const row = {
    batch_id: batchId,
    stage: 'research' as const,
    selection: {
      provider: 'claude' as const,
      authentication: 'subscription' as const,
      model: 'sonnet',
    },
    actual_model: 'claude-sonnet-5-5',
    progress: 'responding' as const,
  }
  vi.mocked(api.work).mockResolvedValue({
    ...work(),
    active_sessions: [
      {
        ...row,
        attempt_id: id,
        job_id: id,
        state: 'running',
        occupies_lane: true,
        session_state: 'running',
        latest_status: {
          text: 'Comparing markings with datasheet candidates',
          at: '2026-11-06T01:02:03.000Z',
        },
        current: true,
      },
      {
        ...row,
        attempt_id: 'f0000000-0000-4000-8000-00000000000f',
        job_id: 'f0000000-0000-4000-8000-00000000000f',
        state: 'waiting_for_user',
        occupies_lane: false,
        session_state: 'waiting_input',
        latest_status: { text: 'Asked how many reels there are', at: '2026-11-06T01:03:00.000Z' },
        current: true,
      },
    ],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)
  await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))
  const panel = screen.getByRole('dialog', { name: 'Workflow details' })
  expect(panel).toHaveTextContent('Comparing markings with datasheet candidates')
  expect(panel).toHaveTextContent('Physical lane occupied')
  expect(panel).toHaveTextContent('Asked how many reels there are')
  expect(panel).toHaveTextContent('Waiting for your input · holds no slot')
  // Each session's own status keeps its time, not only the newest one.
  for (const at of ['2026-11-06T01:02:03.000Z', '2026-11-06T01:03:00.000Z']) {
    expect(panel.querySelector(`time[datetime="${at}"]`)).not.toBeNull()
  }
})

test('a status hint marks the sessions’ status lines updating until a read after it lands', async () => {
  const user = userEvent.setup()
  const api = client()
  const cache = createServerQueryClient()
  vi.mocked(api.work).mockResolvedValue({
    ...work(),
    active_sessions: [
      {
        batch_id: batchId,
        stage: 'research',
        selection: { provider: 'claude', authentication: 'subscription', model: 'sonnet' },
        actual_model: 'claude-sonnet-5-5',
        progress: 'responding',
        attempt_id: id,
        job_id: id,
        state: 'running',
        occupies_lane: true,
        session_state: 'running',
        latest_status: { text: 'Comparing markings', at: '2026-11-06T01:02:03.000Z' },
        current: true,
      },
    ],
  })
  render(
    <ServerStateProvider scope={fixtureScope} client={cache}>
      <HeaderStatus client={api} batchId={batchId} />
    </ServerStateProvider>,
  )
  await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))
  const panel = screen.getByRole('dialog', { name: 'Workflow details' })
  expect(panel).toHaveTextContent('Comparing markings')
  expect(panel).not.toHaveTextContent('Updating…')

  act(() => freshReads(cache).noteHint(() => ({ command: false, display: true })))
  expect(panel).toHaveTextContent('· Updating…')
  await act(async () => {
    await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'header-work') })
  })
  await waitFor(() => expect(panel).not.toHaveTextContent('Updating…'))
})

/** A paused batch's header on a healthy socket, with its workflow panel open. */
async function pausedHeader() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const api = client()
  const cache = createServerQueryClient()
  vi.mocked(api.work).mockImplementation(async () => ({
    ...work(),
    paused_batches: [{ batch_id: batchId, title: 'Packets' }],
  }))
  render(
    <RetainedPollIntervalContext.Provider value={false}>
      <HeaderStatus client={api} batchId={batchId} />
    </RetainedPollIntervalContext.Provider>,
    { cache, clients: { agents: { pause: vi.fn() } as unknown as ApiClients['agents'] } },
  )
  await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))
  const panel = screen.getByRole('dialog', { name: 'Workflow details' })
  expect(await within(panel).findByRole('button', { name: 'Resume' })).toBeEnabled()

  const hint = () =>
    act(async () => {
      freshReads(cache).noteHint()
      void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'header-work') })
      await vi.advanceTimersByTimeAsync(0)
    })

  return { api, panel, hint }
}

test('a workflow read no answer replaces within 10 s of a change reads unavailable, Resume too, until one lands', async () => {
  const { api, panel, hint } = await pausedHeader()
  const slow = deferred<HeaderWorkDto>()
  const answer = await api.work({ batch_id: batchId })
  vi.mocked(api.work).mockImplementationOnce(() => slow.promise)
  await hint()
  expect(panel).not.toHaveTextContent('Workflow read unavailable')

  await act(() => vi.advanceTimersByTimeAsync(10_100))
  expect(panel).toHaveTextContent('Workflow read unavailable')
  expect(within(panel).getByRole('button', { name: 'Resume' })).toBeDisabled()

  await act(async () => slow.resolve({ ...answer, observed_at: new Date().toISOString() }))
  await waitFor(() => expect(panel).not.toHaveTextContent('Workflow read unavailable'))
  expect(within(panel).getByRole('button', { name: 'Resume' })).toBeEnabled()
})

test('a failed workflow read is tried again within 15 s on a healthy socket', async () => {
  const { api, panel, hint } = await pausedHeader()
  vi.mocked(api.work).mockRejectedValueOnce(new Error('offline'))
  await hint()
  await waitFor(() => expect(panel).toHaveTextContent('Workflow read unavailable'))
  const reads = vi.mocked(api.work).mock.calls.length

  await act(() => vi.advanceTimersByTimeAsync(15_100))
  expect(vi.mocked(api.work).mock.calls.length).toBe(reads + 1)
  await waitFor(() => expect(panel).not.toHaveTextContent('Workflow read unavailable'))
})

test('the server menu holds the dev badge, a connection check and server settings, and no theme', async () => {
  const user = userEvent.setup()
  render(<HeaderStatus client={client()} batchId={batchId} />)
  await screen.findByText('InvenTree unreachable')
  await user.click(screen.getByRole('button', { name: 'Connection status' }))
  const panel = screen.getByRole('dialog', { name: 'Connection details' })

  expect(within(panel).getByText('Dev mode')).toBeVisible()
  expect(within(panel).getByRole('button', { name: 'Check connection now' })).toBeEnabled()
  expect(within(panel).getByRole('link', { name: 'Server settings' })).toHaveAttribute(
    'href',
    '#settings/inventree',
  )
  // The theme lives in Settings › Appearance.
  expect(within(panel).queryByRole('radiogroup', { name: 'Theme' })).toBeNull()

  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Connection details' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Connection status' })).toHaveFocus()
})

test('the bar ends with activity, connection and the Settings button', async () => {
  render(<HeaderStatus client={client()} batchId={batchId} />)
  await screen.findByText('InvenTree unreachable')
  const order = [
    screen.getByRole('button', { name: 'Workflow activity' }),
    screen.getByRole('button', { name: 'Connection status' }),
    screen.getByRole('link', { name: 'Settings' }),
  ]

  expect(order[2]).toHaveAttribute('href', '#settings')
  order
    .slice(1)
    .forEach((element, index) =>
      expect(
        order[index].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy(),
    )
})

const stepCounts = {
  questions: 0,
  failed: 0,
  jobs: 0,
  ready: 0,
  running: 0,
  waiting: 0,
  queued: 0,
  ready_lots: 0,
}

/** Stands in for the batch screen, which fills the capture and attention reads the header shares. */
function BatchReads({
  attention,
  read,
}: {
  attention: BatchAttentionDto
  read?: () => Promise<BatchAttentionDto>
}) {
  const queryClient = useQueryClient()
  const attentionKey = serverQueryKey(fixtureScope, 'attention', batchId, '4')
  useQuery({
    queryKey: serverQueryKey(fixtureScope, 'capture', batchId),
    queryFn: async () => ({ id: batchId, title: 'Mouser 3381-22 + bench bag', revision: '4' }),
  })
  // Numbered as the batch screen's own attention read is.
  useQuery({
    queryKey: attentionKey,
    queryFn: freshReads(queryClient).track(attentionKey, read ?? (async () => attention)),
  })
  return null
}

function processingWork(): HeaderWorkDto {
  const session = {
    batch_id: batchId,
    stage: 'research' as const,
    state: 'running' as const,
    selection: null,
    actual_model: null,
    progress: 'responding' as const,
    session_state: 'running' as const,
    latest_status: null,
    current: true,
  }
  return {
    ...work(),
    work: [
      {
        kind: 'processing',
        id,
        batch_id: batchId,
        attempt_id: id,
        stage: 'research',
        state: 'running',
        input_current: true,
        blocked_code: null,
        steps: [
          { stage: 'examine', state: 'ready' },
          { stage: 'research', state: 'running' },
          { stage: 'images', state: 'failed' },
        ],
        steps_complete: true,
      },
    ],
    active_sessions: [
      { ...session, attempt_id: id, job_id: id, occupies_lane: true },
      {
        ...session,
        attempt_id: 'f0000000-0000-4000-8000-00000000000f',
        job_id: 'f0000000-0000-4000-8000-00000000000f',
        occupies_lane: true,
      },
      {
        ...session,
        attempt_id: 'e0000000-0000-4000-8000-00000000000e',
        job_id: 'e0000000-0000-4000-8000-00000000000e',
        occupies_lane: false,
        session_state: 'waiting_input' as const,
      },
    ],
  }
}

const attention: BatchAttentionDto = {
  batch_id: batchId,
  revision: '4',
  processing: {
    questions: 3,
    failed: 1,
    running: 2,
    lots: 0,
    paused: false,
    steps: {
      examine: { ...stepCounts, jobs: 4, ready: 4 },
      research: { ...stepCounts, jobs: 10, ready: 6, running: 2 },
      images: { ...stepCounts, failed: 1, jobs: 2 },
    },
  },
  review: { to_check: 0, changed_after_review: 0, needs_answer: 0, to_decide: 0, records: 0 },
  changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
  items: [],
  items_truncated: false,
}

test('after a live hint the bars stop and the popover says it is updating until both the work and attention reads since then land', async () => {
  const user = userEvent.setup()
  const api = client()
  vi.mocked(api.work).mockResolvedValue(processingWork())
  const cache = createServerQueryClient()

  let releaseAttention: (value: BatchAttentionDto) => void = () => {}

  let attentionReads = 0
  render(
    <ServerStateProvider scope={fixtureScope} client={cache}>
      <BatchReads
        attention={attention}
        read={() => {
          attentionReads += 1
          if (attentionReads === 1) {
            return Promise.resolve(attention)
          }
          return new Promise((resolve) => {
            releaseAttention = resolve
          })
        }}
      />
      <HeaderStatus client={api} batchId={batchId} />
    </ServerStateProvider>,
  )
  await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))

  const moving = () => document.querySelectorAll('[data-animated="true"]').length

  await waitFor(() => expect(moving()).toBeGreaterThan(0))
  const pill = screen.getByRole('button', { name: 'Workflow activity' })
  const panel = screen.getByRole('dialog', { name: 'Workflow details' })
  expect(panel).not.toHaveTextContent('Updating…')
  expect(pill).not.toHaveAccessibleDescription(/^Updating…/)

  act(() => freshReads(cache).noteHint())
  expect(moving()).toBe(0)
  expect(panel).toHaveTextContent('Updating…')

  // The work read lands first; the attention counts still predate the hint.
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'header-work') })
  })
  act(() => {
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'attention') })
  })
  await waitFor(() => expect(attentionReads).toBe(2))
  expect(moving()).toBe(0)
  expect(panel).toHaveTextContent('Updating…')
  expect(pill).toHaveAccessibleDescription(/^Updating…/)

  await act(async () => releaseAttention(attention))
  await waitFor(() => expect(moving()).toBeGreaterThan(0))
  expect(panel).not.toHaveTextContent('Updating…')
  expect(pill).not.toHaveAccessibleDescription(/^Updating…/)
})

test('counts from a newer header read win over older attention counts, so a finished stage stops moving', async () => {
  const user = userEvent.setup()
  const api = client()
  const finished = processingWork()
  finished.work = [
    {
      ...finished.work[0],
      state: 'ready',
      steps: [{ stage: 'research', state: 'ready' }],
    } as HeaderWorkDto['work'][number],
  ]
  finished.active_sessions = []
  finished.batch_steps = [
    {
      batch_id: batchId,
      paused: false,
      lots: 10,
      steps: {
        examine: { ...stepCounts, jobs: 4, ready: 4 },
        research: { ...stepCounts, jobs: 10, ready: 10, ready_lots: 10 },
        images: stepCounts,
      },
      match_work: settledMatchWork,
    },
  ]
  vi.mocked(api.work).mockResolvedValue(finished)
  const cache = createServerQueryClient()
  render(
    <ServerStateProvider scope={fixtureScope} client={cache}>
      {/* The batch screen's attention read starts first, so it is the older read. */}
      <BatchReads attention={attention} />
      <HeaderStatus client={api} batchId={batchId} />
    </ServerStateProvider>,
  )
  await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))
  const panel = await screen.findByRole('dialog', { name: 'Workflow details' })
  const research = await within(panel).findByRole('link', { name: /^Research/ })

  await waitFor(() => expect(research).toHaveTextContent('Done'))
  expect(document.querySelectorAll('[data-animated="true"]')).toHaveLength(0)
})

test('a newer read that couldn’t count the open batch shows no older counts', async () => {
  const api = client()
  vi.mocked(api.work).mockResolvedValue({ ...work(), work: [], work_truncated: true })
  render(
    <ServerStateProvider scope={fixtureScope} client={createServerQueryClient()}>
      {/* The batch screen's attention read starts first, so it is the older read. */}
      <BatchReads attention={attention} />
      <HeaderStatus client={api} batchId={batchId} />
    </ServerStateProvider>,
  )

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).toHaveAccessibleDescription(/^Status incomplete/))
  expect(trigger).not.toHaveTextContent('Images')
})

test('a failed refresh keeps the last stages shown, still, beside the unavailable notice', async () => {
  const user = userEvent.setup()
  const api = client()
  vi.mocked(api.work).mockResolvedValueOnce(processingWork())
  vi.mocked(api.work).mockRejectedValue(new Error('work_read_failed'))
  const cache = createServerQueryClient()
  render(
    <ServerStateProvider scope={fixtureScope} client={cache}>
      <HeaderStatus client={api} batchId={batchId} />
    </ServerStateProvider>,
  )
  await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))
  const panel = await screen.findByRole('dialog', { name: 'Workflow details' })

  const moving = () => document.querySelectorAll('[data-animated="true"]').length

  await waitFor(() => expect(moving()).toBeGreaterThan(0))

  await act(async () => {
    await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'header-work') })
  })

  expect(await within(panel).findByText(/Workflow read unavailable/)).toBeInTheDocument()
  expect(within(panel).getByRole('link', { name: /^Research/ })).toBeInTheDocument()
  expect(moving()).toBe(0)
})

test('inside its batch the activity label names what failed or waits, from the bars’ counts, with no batch name or question count', async () => {
  const api = client()
  vi.mocked(api.work).mockResolvedValue(processingWork())
  render(
    <>
      <BatchReads attention={attention} />
      <HeaderStatus client={api} batchId={batchId} />
    </>,
  )

  // The counts' failed Images job leads, as the bars show it; the waiting one follows.
  expect(await screen.findByText('Images failed · 1')).toBeInTheDocument()
  const trigger = screen.getByRole('button', { name: 'Workflow activity' })
  await waitFor(() =>
    expect(trigger).toHaveAccessibleDescription(/^Images failed · 1 .*Research: 6 of 10$/),
  )
  expect(trigger).not.toHaveTextContent('Mouser 3381-22')
  expect(trigger).not.toHaveTextContent('3')
  // The AI mark leads a working chip.
  expect(trigger.querySelector('[data-ai-mark]')).not.toBeNull()
  const steps = within(trigger).getAllByRole('listitem', { hidden: true })
  expect(steps.map((step) => step.textContent)).toEqual([
    'Examine: done',
    'Research: working',
    'Images: failed',
  ])
})

test('away from the batch the header step counts give the partial fill and "Research: 3 of 5"', async () => {
  const user = userEvent.setup()
  const api = client()
  const step = {
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    questions: 0,
    failed: 0,
    ready_lots: 0,
  }
  vi.mocked(api.work).mockResolvedValue({
    ...processingWork(),
    batch_steps: [
      {
        batch_id: batchId,
        paused: false,
        lots: 5,
        steps: {
          examine: { ...step, jobs: 4, ready: 4 },
          research: { ...step, jobs: 5, ready: 3, running: 1, ready_lots: 3 },
          images: step,
        },
        match_work: settledMatchWork,
      },
    ],
  })
  render(<HeaderStatus client={api} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).toHaveAccessibleDescription(/Research: 3 of 5/))
  const running = trigger.querySelector('[data-state="working"] i')
  expect(running).toHaveStyle({ width: '60%' })

  await user.click(trigger)
  const panel = screen.getByRole('dialog', { name: 'Workflow details' })
  const job = within(panel).getByRole('region', { name: 'Other batch · Processing' })
  expect(job.querySelector('[data-state="working"] i')).toHaveStyle({ width: '60%' })
})

test('inside a batch with no agent work, the pill draws its bars from Match work', async () => {
  const api = client()
  const step = {
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    questions: 0,
    failed: 0,
    ready_lots: 0,
  }
  const quiet = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
  const hold = { choice: 1, other: 0 }
  vi.mocked(api.work).mockResolvedValue({
    ...processingWork(),
    work: [],
    active_sessions: [],
    batch_steps: [
      {
        batch_id: batchId,
        paused: false,
        lots: 1,
        steps: {
          examine: { ...step, jobs: 1, ready: 1 },
          research: step,
          images: step,
        },
        match_work: {
          examine: { ...quiet, questions: 1, unsettled: 1 },
          research: quiet,
          open_questions: 1,
          held: { research: hold, images: hold },
        },
      },
    ],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() =>
    expect(trigger.querySelector('[data-state="waiting_for_you"]')).not.toBeNull(),
  )
  expect(trigger.querySelectorAll('[data-state="queued"]')).toHaveLength(2)
})

test('another batch’s running job doesn’t take the pill from the open batch’s Match work', async () => {
  const api = client()
  const step = {
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    questions: 0,
    failed: 0,
    ready_lots: 0,
  }
  const quiet = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
  const hold = { choice: 1, other: 0 }
  vi.mocked(api.work).mockResolvedValue({
    ...processingWork(),
    // Another batch is running Research: the pill stays on the open batch.
    work: processingWork().work.map((item) => ({ ...item, batch_id: otherBatch })),
    active_sessions: processingWork().active_sessions.map((session) => ({
      ...session,
      batch_id: otherBatch,
    })),
    batch_steps: [
      {
        batch_id: batchId,
        paused: false,
        lots: 1,
        steps: {
          examine: { ...step, jobs: 1, ready: 1 },
          research: step,
          images: step,
        },
        match_work: {
          examine: { ...quiet, questions: 1, unsettled: 1 },
          research: quiet,
          open_questions: 1,
          held: { research: hold, images: hold },
        },
      },
    ],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() =>
    expect(trigger.querySelector('[data-state="waiting_for_you"]')).not.toBeNull(),
  )
  expect(trigger.querySelectorAll('[data-state="queued"]')).toHaveLength(2)
})

test('an import of some of the open batch’s lots doesn’t take the pill from its Match work', async () => {
  const api = client()
  const step = {
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    questions: 0,
    failed: 0,
    ready_lots: 0,
  }
  const quiet = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
  const hold = { choice: 1, other: 0 }
  vi.mocked(api.work).mockResolvedValue({
    ...processingWork(),
    // Some of the batch's lots were imported; the rest wait on a match choice.
    work: [
      importRun({
        id: '30000000-0000-4000-8000-000000000001',
        batch_id: batchId,
        state: 'settled_complete',
      }),
      // The batch's Examine lead finished; the header lists it beside the import.
      {
        kind: 'processing',
        id: '30000000-0000-4000-8000-000000000002',
        batch_id: batchId,
        attempt_id: '30000000-0000-4000-8000-000000000003',
        stage: 'examine',
        state: 'ready',
        input_current: true,
        blocked_code: null,
        steps: [{ stage: 'examine', state: 'ready' }],
        steps_complete: true,
      },
    ],
    active_sessions: [],
    batch_steps: [
      {
        batch_id: batchId,
        paused: false,
        lots: 1,
        steps: {
          examine: { ...step, jobs: 1, ready: 1 },
          research: step,
          images: step,
        },
        match_work: {
          examine: { ...quiet, questions: 1, unsettled: 1 },
          research: quiet,
          open_questions: 1,
          held: { research: hold, images: hold },
        },
      },
    ],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() =>
    expect(trigger.querySelector('[data-state="waiting_for_you"]')).not.toBeNull(),
  )
  expect(trigger.querySelectorAll('[data-state="queued"]')).toHaveLength(2)
})

/** The chip's bars, in order, as a screen reader hears them. */
function barsOf(trigger: HTMLElement) {
  return within(trigger)
    .queryAllByRole('listitem', { hidden: true })
    .map((step) => step.textContent)
}

function parkedSearchWork(): HeaderWorkDto {
  const step = {
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    questions: 0,
    failed: 0,
    ready_lots: 0,
  }
  const quiet = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
  return {
    ...processingWork(),
    // Check again ran while the Research group worked; its turn ended before the search settled.
    work: [
      {
        kind: 'processing',
        id: '40000000-0000-4000-8000-000000000001',
        batch_id: batchId,
        attempt_id: '40000000-0000-4000-8000-000000000002',
        stage: 'research',
        state: 'waiting_for_user',
        input_current: true,
        blocked_code: null,
        parked: true,
        steps: [{ stage: 'research', state: 'waiting_for_user' }],
        steps_complete: false,
      },
    ],
    active_sessions: [],
    batch_steps: [
      {
        batch_id: batchId,
        paused: false,
        lots: 1,
        steps: {
          examine: { ...step, jobs: 1, ready: 1 },
          research: { ...step, jobs: 1, queued: 1 },
          images: step,
        },
        match_work: {
          examine: quiet,
          research: { ...quiet, searching: 1, unsettled: 1 },
          open_questions: 0,
          held: { research: { choice: 0, other: 1 }, images: { choice: 0, other: 1 } },
        },
      },
    ],
  }
}

test('a lot parked for its search after its group’s turn reads as queued, not waiting for you', async () => {
  const user = userEvent.setup()
  const api = client()
  vi.mocked(api.work).mockResolvedValue(parkedSearchWork())
  render(<HeaderStatus client={api} batchId={batchId} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).not.toHaveAccessibleDescription(/waiting for you/i))
  expect(screen.queryByText(/Research waiting for you/)).toBeNull()
  await user.click(trigger)
  const panel = screen.getByRole('dialog', { name: 'Workflow details' })
  const job = within(panel).getAllByRole('region')[0]
  expect(job).toHaveTextContent('Searching InvenTree for 1 lot')
  expect(job).not.toHaveTextContent('Waiting for you')
})

test('away from any batch, “Import queued” draws the queued run, not an earlier run left incomplete', async () => {
  const api = client()
  const done = { ...quietStep, jobs: 1, ready: 1, ready_lots: 1 }
  const read = clearVerdict({}, true)
  read.batch_steps![0].steps = {
    examine: { ...quietStep, jobs: 1, ready: 1 },
    research: done,
    images: done,
  }
  // Only a settled run leaves its batch free to approve another round (`historyIssues`,
  // `intake-server/src/review/authority.service.ts`). The earlier run's ID sorts first.
  const runs = [partialImport('settled_incomplete', 1), partialImport('queued', 2)]
  vi.mocked(api.work).mockResolvedValue(headerRead({ ...read, work: runs }))
  render(<HeaderStatus client={api} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).toHaveAccessibleDescription(/^Import queued/))
  expect(barsOf(trigger)).toEqual(['Approval: done', 'Dispatch: queued', 'Inventory: not started'])
})

test('inside a batch, an import at work leads one that failed, with its own bars', async () => {
  const api = client()
  const settled = { ...quietStep, jobs: 1, ready: 1, ready_lots: 1 }
  const read = clearVerdict()
  read.batch_steps![0].steps = {
    examine: { ...quietStep, jobs: 1, ready: 1 },
    research: settled,
    images: settled,
  }
  const runs = [partialImport('settled_incomplete', 1), partialImport('running', 2)]
  vi.mocked(api.work).mockResolvedValue(headerRead({ ...read, work: runs }))
  render(<HeaderStatus client={api} batchId={batchId} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() =>
    expect(trigger).toHaveAccessibleDescription(/^Import working Import failed · 1/),
  )
  expect(barsOf(trigger)).toEqual(['Approval: done', 'Dispatch: working', 'Inventory: working'])
  expect(trigger).toHaveAccessibleDescription(/1 more job/)
})

test('inside an idle batch, the chip counts another batch’s work without drawing it', async () => {
  const api = client()
  const elsewhere = { ...job('research', 'queued', 7), batch_id: otherBatch }
  vi.mocked(api.work).mockResolvedValue({
    ...work(),
    work: [elsewhere],
    batch_steps: [countedSteps({})],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).toHaveAccessibleDescription(/no agents working 1 more job/))
  expect(barsOf(trigger)).toEqual([])
})

/** A batch whose only work is one lot's Match question, which no job or session stands for. */
function matchQuestion(paused: boolean): HeaderWorkDto {
  const read = clearVerdict({}, paused)
  read.batch_steps![0].steps = {
    examine: { ...quietStep, jobs: 1, ready: 1 },
    research: { ...quietStep, jobs: 1, queued: 1 },
    images: { ...quietStep, jobs: 1, queued: 1 },
  }
  read.batch_steps![0].match_work = {
    examine: { ...quietMatch, questions: 1, unsettled: 1 },
    research: quietMatch,
    open_questions: 1,
    held: { research: { choice: 1, other: 0 }, images: { choice: 1, other: 0 } },
  }
  return headerRead(read)
}

test.each([
  ['paused', true, 'Bench bag'],
  ['not paused', false, 'Other batch'],
])(
  'away from any batch, a %s batch’s Match question leads the chip and is listed',
  async (_, paused, title) => {
    const user = userEvent.setup()
    const api = client()
    vi.mocked(api.work).mockResolvedValue(matchQuestion(paused))
    render(<HeaderStatus client={api} />)

    const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
    await waitFor(() =>
      expect(trigger).toHaveAccessibleDescription(
        `Match waiting for you · 1 ${paused ? 'Bench bag' : 'Application-wide'}`,
      ),
    )
    expect(barsOf(trigger)).toEqual([
      'Examine: waiting for you',
      `Research: ${paused ? 'paused' : 'queued'}`,
      `Images: ${paused ? 'paused' : 'queued'}`,
    ])
    await user.click(trigger)
    const panel = screen.getByRole('dialog', { name: 'Workflow details' })
    expect(within(panel).getByRole('region', { name: `${title} · Processing` })).toHaveTextContent(
      '1 lot needs you to choose a match',
    )
    expect(panel).not.toHaveTextContent('No active work listed')
  },
)

test('inside a batch, another batch’s Match question is counted and listed', async () => {
  const user = userEvent.setup()
  const api = client()
  const read = matchQuestion(false)
  const [entry] = read.batch_steps!
  vi.mocked(api.work).mockResolvedValue({
    ...read,
    batch_steps: [countedSteps({}), { ...entry, batch_id: otherBatch }],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).toHaveAccessibleDescription(/1 more job/))
  await user.click(trigger)
  expect(screen.getByRole('region', { name: 'Other batch · Processing' })).toHaveTextContent(
    '1 lot needs you to choose a match',
  )
})

test('away from any batch, a waiting question leads another batch’s running agent', async () => {
  const api = client()
  const running = { ...job('research', 'running', 7), batch_id: otherBatch }
  vi.mocked(api.work).mockResolvedValue({ ...matchQuestion(true), work: [running] })
  render(<HeaderStatus client={api} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() =>
    expect(trigger).toHaveAccessibleDescription('Match waiting for you · 1 Bench bag 1 more job'),
  )
})

test('away from any batch, an import leading the chip still counts the batch’s paused Processing', async () => {
  const api = client()
  const running = partialImport('running')
  vi.mocked(api.work).mockResolvedValue(headerRead(clearVerdict({ work: [running] }, true)))
  render(<HeaderStatus client={api} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).toHaveAccessibleDescription(/^Import working/))
  expect(trigger).toHaveAccessibleDescription(/1 more job/)
})

test('away from any batch, a running import beside the search doesn’t take the bars from it', async () => {
  const api = client()
  const read = parkedSearchWork()
  const running = partialImport('running')
  vi.mocked(api.work).mockResolvedValue(headerRead({ ...read, work: [...read.work, running] }))
  render(<HeaderStatus client={api} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).toHaveAccessibleDescription(/^Match searching InvenTree/))
  const steps = within(trigger).getAllByRole('listitem', { hidden: true })
  expect(steps.map((step) => step.textContent)).toEqual([
    'Examine: done',
    'Research: working',
    'Images: queued',
  ])
})

test('away from any batch, a parked lot’s Match search reads as searching, as its bars show', async () => {
  const api = client()
  vi.mocked(api.work).mockResolvedValue(parkedSearchWork())
  render(<HeaderStatus client={api} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).toHaveAccessibleDescription(/^Match searching InvenTree/))
  expect(trigger).not.toHaveAccessibleDescription(/Research queued/)
})

const quietStep = {
  jobs: 0,
  ready: 0,
  running: 0,
  waiting: 0,
  queued: 0,
  questions: 0,
  failed: 0,
  ready_lots: 0,
}
const quietMatch = {
  questions: 0,
  waiting_questions: 0,
  searching: 0,
  unavailable: 0,
  unsettled: 0,
}

function researchJob(index: number, extra: { parked?: true } = {}) {
  return {
    kind: 'processing' as const,
    id: `4100000${index}-0000-4000-8000-000000000001`,
    batch_id: batchId,
    attempt_id: `4100000${index}-0000-4000-8000-000000000002`,
    stage: 'research' as const,
    state: 'waiting_for_user' as const,
    input_current: true,
    blocked_code: null,
    ...extra,
    steps: [{ stage: 'research' as const, state: 'waiting_for_user' as const }],
    steps_complete: false,
  }
}

test('a parked lot beside a real wait counts once in the headline and reads queued in Details', async () => {
  const user = userEvent.setup()
  const api = client()
  vi.mocked(api.work).mockResolvedValue({
    ...processingWork(),
    work: [researchJob(1, { parked: true }), researchJob(2)],
    active_sessions: [],
    batch_steps: [
      {
        batch_id: batchId,
        paused: false,
        lots: 2,
        steps: {
          examine: { ...quietStep, jobs: 1, ready: 1 },
          research: { ...quietStep, jobs: 2, waiting: 1, queued: 1, questions: 1 },
          images: quietStep,
        },
        match_work: settledMatchWork,
      },
    ],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)

  expect(await screen.findByText('Research waiting for you · 1')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Workflow activity' }))
  const details = within(screen.getByRole('dialog', { name: 'Workflow details' }))
    .getByText('Details')
    .closest('details')!
  expect(details).toHaveTextContent('research · Queued')
  expect(details).toHaveTextContent('research · Waiting for you')
})

const searchingAgain = {
  examine: { ...quietMatch, searching: 1, unsettled: 1 },
  research: quietMatch,
  open_questions: 1,
  held: { research: { choice: 0, other: 1 }, images: { choice: 0, other: 1 } },
}

test('a question kept through Check again doesn’t make the batch pill ask while Match searches, from the header’s counts', async () => {
  const user = userEvent.setup()
  const api = client()
  vi.mocked(api.work).mockResolvedValue({
    ...processingWork(),
    work: [],
    active_sessions: [],
    batch_steps: [
      {
        batch_id: batchId,
        paused: false,
        lots: 1,
        steps: {
          examine: { ...quietStep, jobs: 1, ready: 1 },
          research: quietStep,
          images: quietStep,
        },
        match_work: searchingAgain,
      },
    ],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)

  // The headline reads the same counts as the bars: Match is searching, not idle.
  expect(await screen.findByText('Match searching InvenTree')).toBeInTheDocument()
  await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))
  const job = within(screen.getByRole('dialog', { name: 'Workflow details' })).getByRole('region', {
    name: /· Processing$/,
  })
  expect(job).toHaveTextContent('Searching InvenTree for 1 lot')
  expect(within(job).queryByText(/Waiting for you/)).toBeNull()
})

for (const [name, examine, pill] of [
  ['searching', { searching: 1, unsettled: 1 }, 'Working'],
  ['couldn’t search', { unavailable: 1, unsettled: 1 }, 'Waiting for you'],
] as const) {
  test(`a batch whose only work is Match shows its pill while Match ${name}`, async () => {
    const user = userEvent.setup()
    const api = client()
    vi.mocked(api.work).mockResolvedValue({
      ...processingWork(),
      work: [],
      active_sessions: [],
      batch_steps: [
        {
          batch_id: batchId,
          paused: false,
          lots: 1,
          steps: {
            examine: quietStep,
            research: quietStep,
            images: quietStep,
          },
          match_work: {
            examine: { ...quietMatch, ...examine },
            research: quietMatch,
            open_questions: 0,
            held: { research: { choice: 0, other: 1 }, images: { choice: 0, other: 1 } },
          },
        },
      ],
    })
    render(<HeaderStatus client={api} batchId={batchId} />)

    await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))
    const job = within(screen.getByRole('dialog', { name: 'Workflow details' })).getByRole(
      'region',
      { name: /· Processing$/ },
    )
    const heading = job.firstElementChild as HTMLElement
    expect(heading).toHaveTextContent(pill)
  })
}

function clearVerdict(extra: Partial<HeaderWorkDto> = {}, paused = false): HeaderWorkDto {
  return {
    ...processingWork(),
    // An operator-entered lot: no Examine attempt, and its stages wait for a group claim.
    work: [],
    active_sessions: [],
    batch_steps: [
      {
        batch_id: batchId,
        paused,
        lots: 1,
        steps: {
          examine: quietStep,
          research: { ...quietStep, jobs: 1, queued: 1 },
          images: { ...quietStep, jobs: 1, queued: 1 },
        },
        match_work: {
          examine: quietMatch,
          research: quietMatch,
          open_questions: 0,
          held: { research: { choice: 0, other: 0 }, images: { choice: 0, other: 0 } },
        },
      },
    ],
    // The header lists every paused live batch (`pausedBatches`, `agents/pause.service.ts`).
    paused_batches: paused ? [{ batch_id: batchId, title: 'Bench bag' }] : [],
    ...extra,
  }
}

/** A run importing some of the batch's lots, in the state given. */
function partialImport(state: ImportRun['state'], n = 14) {
  return importRun({ id: testId('d', n), batch_id: batchId, state })
}

for (const [name, work] of [
  ['with nothing listed', []],
  ['beside a finished import of some lots', [partialImport('settled_complete')]],
] as const) {
  test(`after a clear verdict queues Research and Images, before any claim, the chip shows their bars ${name}`, async () => {
    const user = userEvent.setup()
    const api = client()
    vi.mocked(api.work).mockResolvedValue(clearVerdict({ work: [...work] }))
    render(<HeaderStatus client={api} batchId={batchId} />)

    expect(await screen.findByText('Research queued')).toBeInTheDocument()
    expect(screen.queryByText(/no agents working/)).toBeNull()
    const trigger = screen.getByRole('button', { name: 'Workflow activity' })
    const steps = within(trigger).getAllByRole('listitem', { hidden: true })
    expect(steps.map((step) => step.textContent)).toEqual([
      'Examine: not started',
      'Research: queued',
      'Images: queued',
    ])
    await user.click(trigger)
    const job = within(screen.getByRole('dialog', { name: 'Workflow details' })).getByRole(
      'region',
      { name: /· Processing$/ },
    )
    expect(job.firstElementChild).toHaveTextContent('Queued')
  })
}

test('once newer counts show Processing done, an older running job doesn’t take the chip from a failed import', async () => {
  const api = client()
  const failed = partialImport('recovery_required')
  const done = { ...stepCounts, jobs: 1, ready: 1 }
  // The header doesn't count the batch, so the attention read's counts decide its Processing.
  vi.mocked(api.work).mockResolvedValue({
    ...processingWork(),
    work: [job('images', 'running', 5), failed],
    active_sessions: [],
    batch_steps: [],
  })
  render(
    <>
      <BatchReads
        attention={{
          ...attention,
          processing: {
            ...attention.processing,
            questions: 0,
            failed: 0,
            running: 0,
            steps: { examine: done, research: done, images: done },
          },
        }}
      />
      <HeaderStatus client={api} batchId={batchId} />
    </>,
  )

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).toHaveAccessibleDescription(/^Import failed · 1/))
  expect(trigger).not.toHaveAccessibleDescription(/more job/)
  const steps = within(trigger).getAllByRole('listitem', { hidden: true })
  expect(steps.map((step) => step.textContent)).not.toContain('Images: working')
})

test('with only counted bars of its own, the chip still counts another batch’s work', async () => {
  const api = client()
  const elsewhere = { ...job('research', 'running', 7), batch_id: otherBatch }
  vi.mocked(api.work).mockResolvedValue(clearVerdict({ work: [elsewhere] }))
  render(<HeaderStatus client={api} batchId={batchId} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).toHaveAccessibleDescription(/1 more job/))
})

test('a paused batch whose cleared lots wait for a claim says paused, not queued', async () => {
  const api = client()
  vi.mocked(api.work).mockResolvedValue(clearVerdict({}, true))
  render(<HeaderStatus client={api} batchId={batchId} />)

  // The headline follows the rows, which the pause decides.
  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() => expect(trigger).toHaveAccessibleDescription(/ paused/))
  expect(screen.queryByText('Research queued')).toBeNull()
})

test('a question kept through Check again doesn’t make the batch pill ask while Match searches, from the attention read', async () => {
  const user = userEvent.setup()
  const api = client()
  vi.mocked(api.work).mockResolvedValue({
    ...processingWork(),
    work: [],
    active_sessions: [],
    batch_steps: [],
  })
  const searching = {
    ...attention,
    processing: {
      ...attention.processing,
      questions: 1,
      failed: 0,
      running: 0,
      lots: 1,
      steps: {
        examine: { ...quietStep, jobs: 1, ready: 1 },
        research: quietStep,
        images: quietStep,
      },
      match_work: searchingAgain,
    },
  }
  render(
    <>
      <BatchReads attention={searching} />
      <HeaderStatus client={api} batchId={batchId} />
    </>,
  )

  await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))
  const job = within(screen.getByRole('dialog', { name: 'Workflow details' })).getByRole('region', {
    name: /· Processing$/,
  })
  await waitFor(() => expect(job).toHaveTextContent('Searching InvenTree for 1 lot'))
  expect(within(job).queryByText(/Waiting for you/)).toBeNull()
})

test('a batch the header read does not count shows its running step without a fraction', async () => {
  const api = client()
  vi.mocked(api.work).mockResolvedValue({ ...processingWork(), batch_steps: [] })
  render(<HeaderStatus client={api} />)

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await screen.findByText('Research waiting for you · 1')
  expect(trigger).not.toHaveAccessibleDescription(/ of /)
})

test('without the batch reads the label still names the work and leaves out the question count', async () => {
  const api = client()
  vi.mocked(api.work).mockResolvedValue(processingWork())
  render(<HeaderStatus client={api} batchId={batchId} />)

  expect(await screen.findByText('Research waiting for you · 1')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Workflow activity' })).toHaveAccessibleDescription(
    'Research waiting for you · 1 2 agents working',
  )
})

test('the workflow panel shows each job as step segments and keeps raw IDs out of its text', async () => {
  const user = userEvent.setup()
  const api = client()
  vi.mocked(api.work).mockResolvedValue(processingWork())
  render(<HeaderStatus client={api} batchId={batchId} />)
  await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))
  const panel = screen.getByRole('dialog', { name: 'Workflow details' })

  expect(within(panel).queryByRole('button', { name: /Close/ })).toBeNull()
  expect(within(panel).queryByRole('list', { name: 'Retained steps' })).toBeNull()
  const job = within(panel).getByRole('region', { name: 'Current batch · Processing' })
  expect(within(job).getByText('Research: working')).toBeInTheDocument()
  // The batch's pill and the uncounted Research row both read Working.
  expect(within(job).getAllByText('Working')).toHaveLength(2)
  expect(within(job).getByRole('link', { name: 'Open processing' })).toBeInTheDocument()
  const details = within(job).getByText('Details').closest('details')!
  expect(details).not.toHaveAttribute('open')
  expect(details).toHaveTextContent(`attempt ${id}`)
  expect(details).toHaveTextContent('Physical lane occupied')
  for (const line of within(job).getAllByText(`attempt ${id}`, { exact: false })) {
    expect(line).not.toBeVisible()
  }
})

test('with nothing retained the activity pill says so plainly and drops its accent', async () => {
  render(<HeaderStatus client={client()} batchId={batchId} />)

  expect(await screen.findByText('This batch · no agents working')).toBeInTheDocument()
  const trigger = screen.getByRole('button', { name: 'Workflow activity' })
  expect(trigger).toHaveAccessibleDescription('This batch · no agents working')
  expect(trigger.querySelector('[data-short]')).toHaveAttribute('data-short', 'Idle')
  expect(trigger).toHaveAttribute('data-active', 'false')
  expect(trigger.querySelector('[data-ai-mark]')).toBeNull()
})

test('after live coverage is lost the pill claims no idle until a read started since then lands', async () => {
  const api = client()
  const cache = createServerQueryClient()
  render(
    <ServerStateProvider scope={fixtureScope} client={cache}>
      <HeaderStatus client={api} batchId={batchId} />
    </ServerStateProvider>,
  )
  expect(await screen.findByText('This batch · no agents working')).toBeInTheDocument()

  // Status traffic keeps the claim; a session change holds it until a read after it lands.
  act(() => freshReads(cache).noteHint(() => ({ command: false, display: true })))
  expect(screen.getByText('This batch · no agents working')).toBeInTheDocument()
  act(() => freshReads(cache).noteHint())
  expect(screen.queryByText(/no agents working/)).toBeNull()
  expect(screen.getAllByText('Updating…').length).toBeGreaterThan(0)
  await act(async () => {
    await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'header-work') })
  })
  expect(await screen.findByText('This batch · no agents working')).toBeInTheDocument()

  const fallback = deferred<Awaited<ReturnType<typeof api.work>>>()
  vi.mocked(api.work).mockReturnValueOnce(fallback.promise)
  act(() => freshReads(cache).noteCoverageLost())
  act(() => {
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'header-work') })
  })
  expect(screen.queryByText(/no agents working/)).toBeNull()

  await act(async () => fallback.resolve({ ...work(), observed_at: new Date().toISOString() }))
  expect(await screen.findByText('This batch · no agents working')).toBeInTheDocument()
})

test('other open jobs show as +N beside the named one', async () => {
  const api = client()
  const busy = processingWork()
  vi.mocked(api.work).mockResolvedValue({
    ...busy,
    work: [
      ...busy.work,
      importRun({
        id: 'd0000000-0000-4000-8000-00000000000d',
        batch_id: 'c0000000-0000-4000-8000-00000000000c',
        state: 'running',
      }),
    ],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)

  await screen.findByText('Research waiting for you · 1')
  expect(screen.getByRole('button', { name: 'Workflow activity' })).toHaveAccessibleDescription(
    'Research waiting for you · 1 2 agents working 1 more job',
  )
})

test('the connection panel leads with host, last check and Open InvenTree, and names a test target once', async () => {
  const user = userEvent.setup()
  const api = client()
  const at = new Date().toISOString()
  vi.mocked(api.connection).mockResolvedValue({
    ...connection(),
    target: {
      ...connection().target,
      state: 'reachable',
      kind: 'owned_test',
      writes: 'owned_test',
      observed_at: at,
      failure_code: null,
    },
  })
  render(<HeaderStatus client={api} batchId={batchId} />)
  await user.click(await screen.findByRole('button', { name: 'Connection status' }))
  const panel = screen.getByRole('dialog', { name: 'Connection details' })

  expect(panel).toHaveTextContent('Hostinventory.example.test')
  expect(panel).toHaveTextContent(`Last check${eventTimeText(at, Date.now())}`)
  // The time says which day, with the full date and seconds on hover and to assistive technology.
  expect(within(panel).getByText(eventTimeText(at, Date.now())!)).toHaveAttribute('datetime', at)
  expect(within(panel).getAllByText(/test InvenTree/)).toHaveLength(1)
  expect(within(panel).getByRole('link', { name: 'Open InvenTree' })).toBeVisible()
  expect(within(panel).queryByText(/Application API/)).toBeNull()
})

test('the connection panel names the InvenTree version when the check read one, and leaves it out otherwise', async () => {
  const user = userEvent.setup()
  const api = client()
  const at = new Date().toISOString()
  const reachable = { ...connection().target, state: 'reachable' as const, observed_at: at }
  vi.mocked(api.connection).mockResolvedValue({
    ...connection(),
    target: { ...reachable, version: '0.17.10' },
  })
  const view = render(<HeaderStatus client={api} batchId={batchId} />)
  await user.click(await screen.findByRole('button', { name: 'Connection status' }))
  expect(screen.getByRole('dialog', { name: 'Connection details' })).toHaveTextContent(
    'VersionInvenTree 0.17.10',
  )
  view.unmount()

  vi.mocked(api.connection).mockResolvedValue({
    ...connection(),
    target: { ...reachable, version: null },
  })
  render(<HeaderStatus client={api} batchId={batchId} />)
  await user.click(await screen.findByRole('button', { name: 'Connection status' }))
  expect(screen.getByRole('dialog', { name: 'Connection details' })).not.toHaveTextContent(
    'Version',
  )
})

test('at phone width a failed job still draws a word, never an empty pill', async () => {
  const api = client()
  const busy = processingWork()
  vi.mocked(api.work).mockResolvedValue({
    ...busy,
    work: [
      {
        ...busy.work[0],
        state: 'failed',
        steps: [{ stage: 'research', state: 'failed' }],
      } as HeaderWorkDto['work'][number],
    ],
    active_sessions: [],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)
  await screen.findByText('Research failed · 1')

  expect(
    screen.getByRole('button', { name: 'Workflow activity' }).querySelector('[data-short]'),
  ).toHaveAttribute('data-short', 'Research · 1')
})

/** The server's shape: one retained job per step, each with that one step. */
function job(stage: 'examine' | 'research' | 'images', state: string, n: number) {
  const jobId = `9000000${n}-0000-4000-8000-000000000000`
  return {
    kind: 'processing' as const,
    id: jobId,
    batch_id: batchId,
    attempt_id: jobId,
    stage,
    state,
    input_current: true,
    blocked_code: null,
    steps: [{ stage, state }],
    steps_complete: false,
  } as HeaderWorkDto['work'][number]
}

test('the planned steps come from all of the batch’s jobs, one step each', async () => {
  const api = client()
  vi.mocked(api.work).mockResolvedValue({
    ...work(),
    work: [job('examine', 'ready', 1), job('research', 'running', 2), job('images', 'queued', 3)],
  })
  render(<HeaderStatus client={api} batchId={batchId} />)
  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })

  await waitFor(() =>
    expect(
      within(trigger)
        .getAllByRole('listitem', { hidden: true })
        .map((step) => step.textContent),
    ).toEqual(['Examine: done', 'Research: working', 'Images: queued']),
  )
})

test('an import run keeps its own state, apart from Processing’s questions and agents', async () => {
  const user = userEvent.setup()
  const api = client()
  const busy = processingWork()
  vi.mocked(api.work).mockResolvedValue({
    ...busy,
    work: [
      ...busy.work,
      importRun({
        id: 'd0000000-0000-4000-8000-00000000000d',
        batch_id: batchId,
        state: 'recovery_required',
      }),
    ],
    active_sessions: busy.active_sessions.map((session) => ({
      ...session,
      latest_status: { text: 'Comparing supplier listings', at: new Date().toISOString() },
      current: true,
    })),
  })
  // No failure: an agent waits on Images, so the batch heading asks for the questions.
  const asking = {
    ...attention,
    processing: {
      ...attention.processing,
      failed: 0,
      steps: {
        ...attention.processing.steps,
        images: { ...attention.processing.steps.images, failed: 0, waiting: 1 },
      },
    },
  }
  render(
    <>
      <BatchReads attention={asking} />
      <HeaderStatus client={api} batchId={batchId} />
    </>,
  )
  await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))
  const panel = screen.getByRole('dialog', { name: 'Workflow details' })

  const run = within(panel).getByRole('region', { name: /· Import$/ })
  expect(within(run).getByText('Failed')).toBeInTheDocument()
  expect(run).not.toHaveTextContent('need you')
  expect(run).not.toHaveTextContent('Comparing supplier listings')
  const processing = within(panel).getByRole('region', { name: /· Processing$/ })
  await waitFor(() =>
    expect(within(processing).getByText('Waiting for you · 3')).toBeInTheDocument(),
  )
})

test('at phone width a read that is not current names its state, with no cached count', async () => {
  const api = client()
  vi.mocked(api.work).mockRejectedValue(new Error('offline'))
  render(
    <>
      <BatchReads attention={attention} />
      <HeaderStatus client={api} batchId={batchId} />
    </>,
  )
  await screen.findByText('Status unavailable')
  const trigger = screen.getByRole('button', { name: 'Workflow activity' })

  // The pill carries no question count; the batch header owns it.
  await waitFor(() => expect(trigger.querySelector('[data-short]')).not.toBeNull())
  expect(trigger.querySelector('[data-short]')).toHaveAttribute('data-short', 'Unavailable')
  expect(trigger).not.toHaveTextContent('3')
})

const noJobs = {
  jobs: 0,
  ready: 0,
  running: 0,
  waiting: 0,
  queued: 0,
  questions: 0,
  failed: 0,
  ready_lots: 0,
}

/** The open batch's counts, which the server sends with every read of a batch. */
function countedSteps(research: Partial<typeof noJobs>) {
  return {
    batch_id: batchId,
    paused: false,
    lots: 1,
    steps: {
      examine: noJobs,
      research: { ...noJobs, ...research },
      images: noJobs,
    },
    match_work: settledMatchWork,
  }
}

const secondBatch = 'c0000000-0000-4000-8000-00000000000c'
const thirdBatch = 'd0000000-0000-4000-8000-00000000000d'

/** A batch's cancelled attempt, whose session runs on in its slot until it settles. */
function cancelledHolding(batch: string) {
  const [running] = processingWork().active_sessions
  return {
    ...running,
    batch_id: batch,
    attempt_id: 'c1000000-0000-4000-8000-00000000000c',
    job_id: 'c2000000-0000-4000-8000-00000000000c',
    state: 'cancelled' as const,
  }
}

const ownResearch = job('research', 'running', 5)
const ownSession = {
  ...processingWork().active_sessions[0],
  attempt_id: ownResearch.kind === 'processing' ? ownResearch.attempt_id : '',
  job_id: ownResearch.id,
}

/** Two other batches at work beside an idle open one, with sessions in the order given. */
function twoWorking(sessionOrder: string[]): Partial<HeaderWorkDto> {
  const jobs = [secondBatch, thirdBatch].map((batch, index) => ({
    ...job('images', 'running', 6 + index),
    batch_id: batch,
  }))
  return {
    work: jobs,
    batch_steps: [countedSteps({})],
    active_sessions: sessionOrder.map((batch) => {
      const own = jobs.find((item) => item.batch_id === batch)!
      return { ...ownSession, batch_id: batch, job_id: own.id, attempt_id: own.id }
    }),
  }
}

/** A batch paused by Pause all before anything started on its lot. */
function pausedEmpty(batch: string) {
  return { ...countedSteps({}), batch_id: batch, paused: true }
}

/** One lot answered "Something else" before its Research, and one rebound after it. */
const heldForChoice = {
  ...settledMatchWork,
  examine: { ...settledMatchWork.examine, unsettled: 1 },
  held: { research: { choice: 1, other: 0 }, images: { choice: 1, other: 0 } },
}
const sentBack = {
  ...settledMatchWork,
  research: { ...settledMatchWork.research, unsettled: 1 },
  held: { research: { choice: 0, other: 1 }, images: { choice: 0, other: 1 } },
}

const importing = partialImport('running')

test.each<{
  name: string
  open?: string
  read: Partial<HeaderWorkDto>
  headline: string
  more: number
}>([
  {
    name: 'another batch’s cancelled session holding a slot, with no job of its own',
    open: batchId,
    read: {
      work: [ownResearch],
      batch_steps: [countedSteps({ jobs: 1, running: 1 })],
      active_sessions: [ownSession, cancelledHolding(secondBatch)],
    },
    headline: 'Research working',
    more: 1,
  },
  {
    name: 'that batch once, when it has queued work too',
    open: batchId,
    read: {
      work: [ownResearch, { ...job('images', 'queued', 6), batch_id: secondBatch }],
      batch_steps: [countedSteps({ jobs: 1, running: 1 })],
      active_sessions: [ownSession, cancelledHolding(secondBatch)],
    },
    headline: 'Research working',
    more: 1,
  },
  {
    name: 'only the third batch, when the headline is the held slot itself',
    open: batchId,
    read: {
      work: [job('research', 'queued', 5), { ...job('images', 'queued', 6), batch_id: thirdBatch }],
      batch_steps: [countedSteps({ jobs: 1, queued: 1 })],
      active_sessions: [cancelledHolding(secondBatch)],
    },
    headline: 'Agent lane in use',
    more: 1,
  },
  {
    name: 'the open batch’s own held slot, when its import leads',
    open: batchId,
    read: {
      work: [importing],
      batch_steps: [countedSteps({ jobs: 1 })],
      active_sessions: [cancelledHolding(batchId)],
    },
    headline: 'Import working',
    more: 1,
  },
  {
    name: 'one of two working batches, when the one listed first holds the first slot',
    open: batchId,
    read: twoWorking([secondBatch, thirdBatch]),
    headline: 'Agent lane in use',
    more: 1,
  },
  {
    name: 'one of two working batches, when the one listed last holds the first slot',
    open: batchId,
    read: twoWorking([thirdBatch, secondBatch]),
    headline: 'Agent lane in use',
    more: 1,
  },
  {
    name: 'the open batch’s queued Processing, when its import leads',
    open: batchId,
    read: {
      work: [importing, job('research', 'queued', 5)],
      batch_steps: [countedSteps({ jobs: 1, queued: 1 })],
    },
    headline: 'Import working',
    more: 1,
  },
  {
    name: 'another batch’s queue away from a batch, when the headline has only a session',
    read: {
      work: [{ ...job('images', 'queued', 6), batch_id: thirdBatch }],
      active_sessions: [cancelledHolding(secondBatch)],
    },
    headline: '1 agent working',
    more: 1,
  },
  {
    name: 'an import away from its batch, when the headline is that batch’s held slot',
    read: { work: [importing], active_sessions: [cancelledHolding(batchId)] },
    headline: '1 agent working',
    more: 1,
  },
  {
    name: 'a paused batch whose lots wait for a claim, with no job listed',
    open: batchId,
    read: {
      work: [ownResearch],
      batch_steps: [
        countedSteps({ jobs: 1, running: 1 }),
        { ...countedSteps({ jobs: 1, queued: 1 }), batch_id: secondBatch, paused: true },
      ],
      active_sessions: [ownSession],
    },
    headline: 'Research working',
    more: 1,
  },
  {
    name: 'a paused batch whose lot waits for a choice',
    open: batchId,
    read: {
      work: [ownResearch],
      batch_steps: [
        countedSteps({ jobs: 1, running: 1 }),
        { ...pausedEmpty(secondBatch), match_work: heldForChoice },
      ],
      active_sessions: [ownSession],
    },
    headline: 'Research working',
    more: 1,
  },
  {
    name: 'a paused batch whose researched lot went back to Match',
    open: batchId,
    read: {
      work: [ownResearch],
      batch_steps: [
        countedSteps({ jobs: 1, running: 1 }),
        { ...pausedEmpty(secondBatch), match_work: sentBack },
      ],
      active_sessions: [ownSession],
    },
    headline: 'Research working',
    more: 1,
  },
  {
    name: 'no paused batch without work, beside an idle open one',
    open: batchId,
    read: { batch_steps: [countedSteps({}), pausedEmpty(secondBatch), pausedEmpty(thirdBatch)] },
    headline: 'no agents working',
    more: 0,
  },
  {
    name: 'no paused batch without work, away from a batch',
    read: { batch_steps: [pausedEmpty(secondBatch), pausedEmpty(thirdBatch)] },
    headline: 'Agent activity',
    more: 0,
  },
])('+N counts $name', async ({ open, read, headline, more }) => {
  const api = client()
  vi.mocked(api.work).mockResolvedValue({ ...work(), ...read })
  render(<HeaderStatus client={api} batchId={open} />)
  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })

  await waitFor(() => expect(trigger).toHaveTextContent(headline))
  if (more) {
    expect(trigger).toHaveAccessibleDescription(new RegExp(`\\b${more} more job`))
  } else {
    expect(trigger).not.toHaveAccessibleDescription(/more job/)
  }
})

test('outside a batch the activity label names the batch it shows, from that batch’s cached read', async () => {
  const api = client()
  vi.mocked(api.work).mockResolvedValue(processingWork())
  render(
    <>
      <BatchReads attention={attention} />
      <HeaderStatus client={api} />
    </>,
  )

  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })
  await waitFor(() =>
    expect(trigger).toHaveAccessibleDescription(
      /^Research waiting for you · 1 Mouser 3381-22 \+ bench bag/,
    ),
  )
})

test('outside a batch the pill shows only the work of the batch its headline names', async () => {
  const api = client()
  const other = 'c0000000-0000-4000-8000-00000000000c'
  vi.mocked(api.work).mockResolvedValue({
    ...work(),
    // The waiting batch's own work rows are cut from the list; only its session remains.
    work: [{ ...job('images', 'running', 9), batch_id: other } as HeaderWorkDto['work'][number]],
    active_sessions: [
      {
        attempt_id: id,
        batch_id: batchId,
        job_id: id,
        stage: 'research',
        state: 'waiting_for_user',
        selection: null,
        actual_model: null,
        progress: 'settled',
        occupies_lane: false,
        session_state: 'waiting_input',
        latest_status: null,
        current: true,
      },
    ],
    work_truncated: true,
  })
  render(<HeaderStatus client={api} />)
  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })

  await screen.findByText('Research waiting for you')
  expect(within(trigger).queryAllByRole('listitem', { hidden: true })).toHaveLength(0)
})

describe('at phone width', () => {
  let restore = () => undefined as void

  beforeEach(() => {
    restore = stubPhoneViewport()
  })

  afterEach(() => restore())

  test('the bar holds the agents status button and a menu button carrying the connection dot', async () => {
    const api = client()
    vi.mocked(api.work).mockResolvedValue(processingWork())
    render(<HeaderStatus client={api} batchId={batchId} />)

    const menu = await screen.findByRole('button', { name: 'Menu, InvenTree unreachable' })
    expect(menu.querySelector('[data-tone="bad"]')).not.toBeNull()
    // The connection control and the Settings gear move into the menu.
    expect(screen.queryByRole('button', { name: 'Connection status' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Settings' })).toBeNull()

    const status = screen.getByRole('button', { name: 'Workflow activity' })
    expect(status.querySelector('[data-ai-mark]')).not.toBeNull()
    await waitFor(() =>
      expect(status).toHaveAccessibleDescription(
        /Examine: done, Research: working, Images: failed/,
      ),
    )
    expect(status.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('the menu holds Agents, Settings, the server with Open InvenTree, and the theme, and Escape returns focus', async () => {
    const user = userEvent.setup()
    render(<HeaderStatus client={client()} batchId={batchId} />)
    const trigger = await screen.findByRole('button', { name: 'Menu, InvenTree unreachable' })

    await user.click(trigger)
    const menu = screen.getByRole('dialog', { name: 'Menu' })
    expect(within(menu).getByRole('link', { name: 'Agents' })).toHaveAttribute('href', '#agents')
    expect(within(menu).getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '#settings',
    )
    expect(within(menu).getByText('InvenTree unreachable')).toBeInTheDocument()
    const link = within(menu).getByRole('link', { name: 'Open InvenTree' })
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(within(menu).getByRole('radiogroup', { name: 'Theme' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  test('the bar announces connection changes; the condensed copy does not repeat them', async () => {
    const api = client()
    const { unmount } = render(<HeaderStatus client={api} batchId={batchId} />)
    await waitFor(() =>
      expect(
        screen.getAllByRole('status').some((node) => node.textContent === 'InvenTree unreachable'),
      ).toBe(true),
    )
    unmount()

    render(<HeaderStatus client={api} batchId={batchId} variant="condensed" />)
    await screen.findByRole('button', { name: 'Menu, InvenTree unreachable' })
    expect(
      screen.queryAllByRole('status').some((node) => node.textContent === 'InvenTree unreachable'),
    ).toBe(false)
  })

  test('a failure keeps its word beside the spinner of work still running', async () => {
    const api = client()
    vi.mocked(api.work).mockResolvedValue({
      ...work(),
      work: [job('research', 'running', 1), job('images', 'failed', 2)],
    })
    render(<HeaderStatus client={api} batchId={batchId} />)
    const status = await screen.findByRole('button', { name: 'Workflow activity' })

    await waitFor(() =>
      expect(status.querySelector('[data-short]')).toHaveAttribute('data-short', 'Images · 1'),
    )
    expect(status).toHaveAccessibleDescription(/^Images failed · 1/)
  })

  test('the agents status button always carries the AI mark, even with nothing running', async () => {
    render(<HeaderStatus client={client()} batchId={batchId} />)

    expect(await screen.findByText('This batch · no agents working')).toBeInTheDocument()
    const status = screen.getByRole('button', { name: 'Workflow activity' })
    expect(status.querySelector('[data-ai-mark]')).not.toBeNull()
  })

  test("the condensed copy shares the bar's reads: mounting it sends none and shows them at once", async () => {
    const api = client()
    const view = render(
      <HeaderObservationsProvider client={api} batchId={batchId}>
        <HeaderStatus client={api} batchId={batchId} />
      </HeaderObservationsProvider>,
    )
    await screen.findByRole('button', { name: 'Menu, InvenTree unreachable' })
    const reads =
      vi.mocked(api.connection).mock.calls.length + vi.mocked(api.work).mock.calls.length

    view.rerender(
      <HeaderObservationsProvider client={api} batchId={batchId}>
        <HeaderStatus client={api} batchId={batchId} />
        <HeaderStatus client={api} batchId={batchId} variant="condensed" />
      </HeaderObservationsProvider>,
    )
    expect(screen.getAllByRole('button', { name: 'Menu, InvenTree unreachable' })).toHaveLength(2)
    expect(
      vi.mocked(api.connection).mock.calls.length + vi.mocked(api.work).mock.calls.length,
    ).toBe(reads)
  })

  test('the condensed variant shows only the mark and spinner, with no second live region', async () => {
    const api = client()
    vi.mocked(api.work).mockResolvedValue(processingWork())
    render(<HeaderStatus client={api} batchId={batchId} variant="condensed" />)

    const status = await screen.findByRole('button', { name: 'Workflow activity' })
    await waitFor(() => expect(status.querySelector('[data-ai-mark]')).not.toBeNull())
    expect(within(status).queryAllByRole('listitem', { hidden: true })).toHaveLength(0)
    expect(within(status).queryByRole('status')).toBeNull()
    expect(screen.getByRole('button', { name: 'Menu, InvenTree unreachable' })).toBeInTheDocument()
  })
})

test('the server menu names a designated target, and says a read-only one writes nowhere', async () => {
  const user = userEvent.setup()
  const api = client()
  const reachable = {
    ...connection().target,
    state: 'reachable' as const,
    kind: 'configured' as const,
    failure_code: null,
  }
  vi.mocked(api.connection).mockResolvedValue({
    ...connection(),
    target: {
      ...reachable,
      writes: 'designated_server',
      write_label: 'Workshop InvenTree',
      writer_username: 'intake-writer',
    },
  })
  const view = render(<HeaderStatus client={api} batchId={batchId} />)
  await user.click(await screen.findByRole('button', { name: 'Connection status' }))
  const panel = screen.getByRole('dialog', { name: 'Connection details' })
  expect(panel).toHaveTextContent('Approvals add records to Workshop InvenTree.')
  expect(panel).not.toHaveTextContent(/test InvenTree|live inventory/)
  view.unmount()

  vi.mocked(api.connection).mockResolvedValue({
    ...connection(),
    target: { ...reachable, writes: 'none', write_label: null, writer_username: null },
  })
  render(<HeaderStatus client={api} batchId={batchId} />)
  await user.click(await screen.findByRole('button', { name: 'Connection status' }))
  expect(screen.getByRole('dialog', { name: 'Connection details' })).toHaveTextContent(
    'Approvals can’t write anywhere: this InvenTree is read-only.',
  )
})

test('a background read that started before a check never replaces its result', async () => {
  const user = userEvent.setup()
  const api = client()
  render(<HeaderStatus client={api} batchId={batchId} />)
  await screen.findByText('InvenTree unreachable')
  let finishRead: ((value: ConnectionStatusDto) => void) | undefined
  vi.mocked(api.connection).mockImplementation(
    () =>
      new Promise<ConnectionStatusDto>((resolve) => {
        finishRead = resolve
      }),
  )
  // The page regains focus: a read starts and is still running when the check answers.
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  const reachable = connection()
  api.checkConnection = vi.fn(async () => ({
    ...reachable,
    target: { ...reachable.target, state: 'reachable', failure_code: null },
  }))
  await user.click(screen.getByRole('button', { name: 'Connection status' }))
  const panel = screen.getByRole('dialog', { name: 'Connection details' })
  await user.click(within(panel).getByRole('button', { name: 'Check connection now' }))
  expect(await screen.findAllByText('inventory.example.test')).not.toHaveLength(0)
  expect(finishRead, 'the background read is running').toBeDefined()
  await act(async () => {
    finishRead?.(connection())
    await new Promise((done) => setTimeout(done, 50))
  })
  expect(screen.queryByText('InvenTree unreachable')).toBeNull()
})

test('before the work is first read, the phone pill shows a skeleton rather than a word', async () => {
  const api = client()
  vi.mocked(api.work).mockReturnValue(new Promise(() => undefined))
  render(<HeaderStatus client={api} batchId={batchId} />)
  const trigger = await screen.findByRole('button', { name: 'Workflow activity' })

  expect(trigger.querySelector('[data-short]')).toBeNull()
  expect(trigger.querySelector('[data-reading]')).not.toBeNull()
})

test('polling updates the badge within five seconds of a successful recovery without focus or socket events', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const api = client()
  const snapshot = connection()
  api.connection = vi.fn(async () => snapshot)
  try {
    render(<HeaderStatus client={api} />)
    await screen.findByText('InvenTree unreachable')
    const recovered = connection()
    recovered.target.state = 'reachable'
    recovered.target.failure_code = null
    api.connection = vi.fn(async () => recovered)
    await act(async () => vi.advanceTimersByTimeAsync(4500))
    expect(await screen.findByText('inventory.example.test')).toBeVisible()
  } finally {
    vi.useRealTimers()
  }
})

test.each(['poll', 'manual', 'late manual'])(
  'short outage recovery accepts a newer target observation from a %s check',
  async (source) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    const before = connection()
    const read = vi.fn(async () => undefined)

    const restoreBootstrap = () => undefined

    api.connection = vi.fn(async () => before)
    api.checkConnection = vi.fn(async () => before)
    const view = render(
      <IntakeConnectionProvider
        read={read}
        refreshBootstrap={restoreBootstrap}
        bootstrapFailed={false}
      >
        <HeaderStatus client={api} />
      </IntakeConnectionProvider>,
    )
    try {
      await screen.findByText('InvenTree unreachable')
      let resolveOlder!: (value: ConnectionStatusDto) => void
      if (source === 'late manual') {
        vi.mocked(api.checkConnection).mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveOlder = resolve
            }),
        )
        fireEvent.click(screen.getByRole('button', { name: 'Connection status' }))
        fireEvent.click(screen.getByRole('button', { name: 'Check connection now' }))
        await screen.findByRole('button', { name: 'Checking…' })
      }
      read.mockRejectedValueOnce(new Error('intake offline'))
      await act(async () => vi.advanceTimersByTimeAsync(10_100))
      await screen.findAllByText('No connection to Intake')
      await act(async () => vi.advanceTimersByTimeAsync(4500))
      await screen.findAllByText('Reading connection…')
      expect(screen.queryByText('InvenTree unreachable')).toBeNull()
      const after = connection()
      after.target.state = 'reachable'
      after.target.failure_code = null
      api.checkConnection = vi.fn(async () => after)
      if (source === 'manual') {
        fireEvent.click(screen.getByRole('button', { name: 'Connection status' }))
        fireEvent.click(screen.getByRole('button', { name: 'Check connection now' }))
      } else {
        await act(async () => vi.advanceTimersByTimeAsync(4100))
      }
      expect((await screen.findAllByText('inventory.example.test'))[0]).toBeVisible()
      if (source === 'late manual') {
        await act(async () => {
          resolveOlder(before)
        })
        expect(screen.queryByText('InvenTree unreachable')).toBeNull()
        expect(screen.getAllByText('inventory.example.test')[0]).toBeVisible()
      }
    } finally {
      view.unmount()
      vi.useRealTimers()
    }
  },
)

describe('a contact recovery check racing other connection reads', () => {
  /** Mounts the hook under a contact observer, and returns its latest result. */
  function observe(api: HeaderClient, read: () => Promise<unknown>) {
    const latest: { current?: ReturnType<typeof useHeaderObservations> } = {}

    function Probe() {
      latest.current = useHeaderObservations(api)
      return null
    }

    const view = render(
      <IntakeConnectionProvider
        read={read}
        refreshBootstrap={() => undefined}
        bootstrapFailed={false}
      >
        <Probe />
      </IntakeConnectionProvider>,
    )
    return { latest, view }
  }

  /** Takes contact down and back, so a recovery check starts. */
  async function recover(read: ReturnType<typeof vi.fn>) {
    read.mockRejectedValueOnce(new Error('intake offline'))
    await act(async () => vi.advanceTimersByTimeAsync(10_100))
    await act(async () => vi.advanceTimersByTimeAsync(4500))
  }

  function held<T>() {
    let settle!: (value: T) => void
    const promise = new Promise<T>((resolve) => {
      settle = resolve
    })
    return { promise, settle }
  }

  function reachable(): ConnectionStatusDto {
    const value = connection()
    return { ...value, target: { ...value.target, state: 'reachable', failure_code: null } }
  }

  test('an old token’s recovery check, answered after a replacement token was read, is not shown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    const read = vi.fn(async () => undefined)
    const check = held<ConnectionStatusDto>()
    api.checkConnection = vi.fn(() => check.promise)
    const { latest, view } = observe(api, read)
    try {
      await waitFor(() => expect(latest.current?.connection.data).toBeDefined())
      await recover(read)
      await waitFor(() => expect(api.checkConnection).toHaveBeenCalledOnce())
      // The replacement token is saved and read while the old token's check is still out.
      vi.mocked(api.replaceInventoryCredential).mockResolvedValueOnce({
        credential_source: 'saved',
        credential_saved_at: new Date().toISOString(),
      })
      api.connection = vi.fn(async () => reachable())
      await act(async () => {
        await latest.current?.replaceToken('fresh-token')
      })
      await waitFor(() => expect(latest.current?.connection.data?.target.state).toBe('reachable'))
      const refused = connection()
      await act(async () => {
        check.settle({
          ...refused,
          target: {
            ...refused.target,
            failure_code: 'unauthorized',
            observed_at: new Date(Date.now() + 1000).toISOString(),
          },
        })
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(latest.current?.connection.data?.target.state).toBe('reachable')
    } finally {
      view.unmount()
      vi.useRealTimers()
    }
  })

  test('a recovery check answering after a newer manual check keeps the newer observation', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    const read = vi.fn(async () => undefined)
    const automatic = held<ConnectionStatusDto>()
    const newer = reachable()
    api.checkConnection = vi
      .fn<HeaderClient['checkConnection']>()
      .mockImplementationOnce(() => automatic.promise)
      .mockImplementation(async () => newer)
    const { latest, view } = observe(api, read)
    try {
      await waitFor(() => expect(latest.current?.connection.data).toBeDefined())
      await recover(read)
      await waitFor(() => expect(api.checkConnection).toHaveBeenCalledOnce())
      // The manual check observes after the automatic one, which is still out.
      newer.target.observed_at = new Date(Date.now() + 60_000).toISOString()
      api.connection = vi.fn(async () => newer)
      await act(async () => {
        await latest.current?.check.mutateAsync()
      })
      await waitFor(() =>
        expect(latest.current?.connection.data?.target.observed_at).toBe(newer.target.observed_at),
      )
      // The automatic check answers last, from an older observation.
      const older = connection()
      await act(async () => {
        automatic.settle({
          ...older,
          target: { ...older.target, observed_at: new Date(Date.now() + 30_000).toISOString() },
        })
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(latest.current?.connection.data?.target.state).toBe('reachable')
      expect(latest.current?.connection.data?.target.observed_at).toBe(newer.target.observed_at)
    } finally {
      view.unmount()
      vi.useRealTimers()
    }
  })

  test('a manual check answering after a later recovery check keeps the recovery’s result', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    const read = vi.fn(async () => undefined)
    const manual = held<ConnectionStatusDto>()
    const recovered = reachable()
    api.checkConnection = vi
      .fn<HeaderClient['checkConnection']>()
      .mockImplementationOnce(async () => connection())
      .mockImplementationOnce(() => manual.promise)
      .mockImplementation(async () => recovered)
    const { latest, view } = observe(api, read)
    try {
      await waitFor(() => expect(latest.current?.connection.data).toBeDefined())
      await recover(read)
      await waitFor(() => expect(api.checkConnection).toHaveBeenCalledOnce())
      let checked!: Promise<unknown>
      act(() => {
        checked = latest.current!.check.mutateAsync()
      })
      await waitFor(() => expect(api.checkConnection).toHaveBeenCalledTimes(2))
      // Recovery's next check is sent after the manual one and answers first.
      recovered.target.observed_at = new Date(Date.now() + 60_000).toISOString()
      await act(async () => vi.advanceTimersByTimeAsync(4500))
      await waitFor(() => expect(latest.current?.connection.data?.target.state).toBe('reachable'))
      const older = connection()
      await act(async () => {
        manual.settle({
          ...older,
          target: { ...older.target, state: 'unavailable', failure_code: 'unreachable' },
        })
        await checked
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(latest.current?.connection.data?.target.state).toBe('reachable')
      expect(latest.current?.connection.data?.target.observed_at).toBe(recovered.target.observed_at)
    } finally {
      view.unmount()
      vi.useRealTimers()
    }
  })

  test('a read that started before a recovery check never replaces its result', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    const read = vi.fn(async () => undefined)
    const check = held<ConnectionStatusDto>()
    api.checkConnection = vi.fn(() => check.promise)
    const { latest, view } = observe(api, read)
    try {
      await waitFor(() => expect(latest.current?.connection.data).toBeDefined())
      await recover(read)
      await waitFor(() => expect(api.checkConnection).toHaveBeenCalledOnce())
      // A foreground read starts, and is still out when the check confirms the recovery.
      const older = held<ConnectionStatusDto>()
      api.connection = vi.fn(() => older.promise)
      act(() => {
        window.dispatchEvent(new Event('focus'))
      })
      await waitFor(() => expect(api.connection).toHaveBeenCalled())
      await act(async () => {
        check.settle({
          ...reachable(),
          target: { ...reachable().target, observed_at: new Date(Date.now() + 1000).toISOString() },
        })
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(latest.current?.connection.data?.target.state).toBe('reachable')
      await act(async () => {
        older.settle(connection())
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(latest.current?.connection.data?.target.state).toBe('reachable')
    } finally {
      view.unmount()
      vi.useRealTimers()
    }
  })
})

describe('header work read cadence', () => {
  /** Counts work reads over `elapsedMs` at the given retained poll interval. */
  async function workReads(poll: number | false, elapsedMs: number) {
    vi.useFakeTimers()
    const api = client()
    render(
      <RetainedPollIntervalContext.Provider value={poll}>
        <HeaderStatus client={api} batchId={batchId} />
      </RetainedPollIntervalContext.Provider>,
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(elapsedMs)
    })
    return vi.mocked(api.work).mock.calls.length
  }

  test('a live channel verifies the work read every 45 seconds', async () => {
    // Reads at 0, 45 and 90 seconds.
    expect(await workReads(false, 100_000)).toBe(3)
  })

  test('the verification interval leaves a successful read fresh until the next one', () => {
    expect(OCCUPANCY_VERIFY_MS).toBeLessThan(HEADER_FRESH_MS)
  })

  test('a truncated channel reads work every 15 seconds', async () => {
    // Reads at 0, 15, 30, 45 and 60 seconds.
    expect(await workReads(15_000, 61_000)).toBe(5)
  })

  test('an unavailable channel reads work every 2 seconds', async () => {
    // Reads at 0, 2, 4, 6, 8 and 10 seconds.
    expect(await workReads(2000, 10_500)).toBe(6)
  })

  test('a background tab makes no timed work reads', async () => {
    focusManager.setFocused(false)
    try {
      expect(await workReads(false, 100_000)).toBe(1)
    } finally {
      focusManager.setFocused(undefined)
    }
  })
})

// TODO(#723): these step 61–130 s of fake time and can pass Vitest's 5 s timeout under heavy load.
describe('Resume on a quiet live channel', () => {
  function pausedWork(): HeaderWorkDto {
    return { ...work(), paused_batches: [{ batch_id: batchId, title: 'Heyyy' }] }
  }

  /** Renders a live header whose first work read shows the batch paused, with no hints after. */
  async function quietHeader(later: () => Promise<HeaderWorkDto>) {
    vi.useFakeTimers()
    const api = client()
    vi.mocked(api.work).mockImplementationOnce(async () => pausedWork())
    vi.mocked(api.work).mockImplementation(later)
    render(
      <RetainedPollIntervalContext.Provider value={false}>
        <HeaderStatus client={api} batchId={batchId} />
      </RetainedPollIntervalContext.Provider>,
      { clients: { agents: { pause: vi.fn() } as never } },
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Workflow activity' }))
    return api
  }

  async function after(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
    return screen.getByRole('region', { name: 'Heyyy · Processing' })
  }

  test('stays available past 60 seconds while the verification reads succeed', async () => {
    await quietHeader(async () => pausedWork())
    const group = await after(130_000)
    expect(within(group).getByRole('button', { name: 'Resume' })).toBeEnabled()
    expect(group).not.toHaveTextContent('Resume waits for a current workflow read.')
  })

  test('becomes unavailable once a slow verification read leaves the last one over 60 seconds old', async () => {
    await quietHeader(() => new Promise<HeaderWorkDto>(() => undefined))
    expect(within(await after(50_000)).getByRole('button', { name: 'Resume' })).toBeEnabled()
    const group = await after(11_000)
    expect(within(group).getByRole('button', { name: 'Resume' })).toBeDisabled()
    expect(group).toHaveTextContent('Resume waits for a current workflow read.')
  })

  test('becomes unavailable once failing verification reads leave the last one over 60 seconds old', async () => {
    await quietHeader(async () => {
      throw new Error('work_unavailable')
    })
    const group = await after(61_000)
    expect(within(group).getByRole('button', { name: 'Resume' })).toBeDisabled()
    expect(group).toHaveTextContent('Resume waits for a current workflow read.')
  })
})

// TODO(#723): steps OCCUPANCY_VERIFY_MS of fake time and can pass Vitest's 5 s timeout under heavy load.
test('a released slot shows after the next verification read, with no hint', async () => {
  vi.useFakeTimers()
  const api = client()
  vi.mocked(api.work).mockImplementationOnce(async () => ({
    ...work(),
    active_sessions: processingWork().active_sessions,
  }))
  render(
    <RetainedPollIntervalContext.Provider value={false}>
      <HeaderStatus client={api} batchId={batchId} />
    </RetainedPollIntervalContext.Provider>,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  fireEvent.click(screen.getByRole('button', { name: 'Workflow activity' }))
  const panel = screen.getByRole('dialog', { name: 'Workflow details' })
  expect(panel).toHaveTextContent('Physical lane occupied')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(OCCUPANCY_VERIFY_MS)
  })
  expect(panel).not.toHaveTextContent('Physical lane occupied')
})

test('with contact recovery pending, a reconnect, ready and reset send no further check', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const sockets: LiveSocket[] = []
  vi.stubGlobal(
    'WebSocket',
    class extends LiveSocket {
      constructor() {
        super()
        sockets.push(this)
      }
    },
  )
  const api = client()
  const read = vi.fn(async () => undefined)
  // The recovery check stays open, so only another trigger could send a second one.
  api.checkConnection = vi.fn(() => new Promise<ConnectionStatusDto>(() => undefined))
  const view = render(
    <LiveUpdates csrfToken={'a'.repeat(64)} refreshBootstrap={() => undefined}>
      <IntakeConnectionProvider
        read={read}
        refreshBootstrap={() => undefined}
        bootstrapFailed={false}
      >
        <HeaderStatus client={api} />
      </IntakeConnectionProvider>
    </LiveUpdates>,
  )
  try {
    await screen.findByText('InvenTree unreachable')
    read.mockRejectedValueOnce(new Error('intake offline'))
    await act(async () => vi.advanceTimersByTimeAsync(10_100))
    await act(async () => vi.advanceTimersByTimeAsync(4500))
    await screen.findAllByText('Reading connection…')
    expect(api.checkConnection).toHaveBeenCalledOnce()

    const ready = { type: 'ready', protocol: LIVE_PROTOCOL, cursors: [], truncated: false }
    await act(async () => {
      sockets[0].onopen?.()
      sockets[0].frame(ready)
      await vi.advanceTimersByTimeAsync(200)
      // The socket drops and a replacement is ready, with a reset cursor.
      sockets[0].onclose?.({ code: 1006 })
      await vi.advanceTimersByTimeAsync(1500)
      sockets[1].onopen?.()
      sockets[1].frame({
        ...ready,
        cursors: [{ stream_id: '30000000-0000-4000-8000-000000000003', sequence: '1' }],
      })
      await vi.advanceTimersByTimeAsync(200)
      // A reset window: more changes than the server would replay.
      sockets[1].frame({
        type: 'changed',
        protocol: LIVE_PROTOCOL,
        batch_id: '10000000-0000-4000-8000-000000000001',
        stream_id: '30000000-0000-4000-8000-000000000003',
        sequence: '200',
        reset: true,
      })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(api.checkConnection).toHaveBeenCalledOnce()
  } finally {
    view.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

/** A browser socket the test drives by hand. */
class LiveSocket {
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onclose?: (event: { code: number }) => void
  onerror?: () => void

  send() {}

  close() {}

  frame(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) })
  }
}

test('a pushed status line shows in the open panel with its time, without another read', async () => {
  const user = userEvent.setup()
  const api = client()
  const cache = createServerQueryClient()
  const session = {
    batch_id: batchId,
    job_id: id,
    stage: 'research' as const,
    selection: null,
    actual_model: null,
    progress: 'responding' as const,
    occupies_lane: true,
    attempt_id: id,
    state: 'running' as const,
    session_state: 'running' as const,
    latest_status: { text: 'Comparing markings', at: '2026-11-06T01:02:03.000Z', seq: '40' },
    current: true,
  }
  vi.mocked(api.work).mockResolvedValue({ ...work(), active_sessions: [session] })
  render(
    <RetainedPollIntervalContext.Provider value={false}>
      <HeaderStatus client={api} batchId={batchId} />
    </RetainedPollIntervalContext.Provider>,
    { cache },
  )
  await user.click(await screen.findByRole('button', { name: 'Workflow activity' }))
  const panel = screen.getByRole('dialog', { name: 'Workflow details' })
  expect(panel).toHaveTextContent('Comparing markings')
  const reads = vi.mocked(api.work).mock.calls.length

  pushLine(cache, session.attempt_id, '41', 'Checking the pinout')
  expect(panel).toHaveTextContent('Checking the pinout')
  expect(panel).not.toHaveTextContent('Comparing markings')
  expect(panel.querySelector('time[datetime="2026-11-06T01:04:00.000Z"]')).not.toBeNull()
  expect(api.work).toHaveBeenCalledTimes(reads)
})
