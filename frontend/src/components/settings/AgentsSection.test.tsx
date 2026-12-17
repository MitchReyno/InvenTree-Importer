import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { sessionList, sessionRow } from '#/test/agent-sessions'
import { sessionListKey } from '#/agents/session-list'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from 'vitest'
import type {
  AgentSessionListDto,
  AgentSettingsDto,
  AgentSettingsUpdateDto,
  ProviderStatusDto,
} from '@invimport/contracts'
import { IntakeRequestError, type agentsClient } from '@invimport/contracts/client'
import { useQueryClient } from '@tanstack/react-query'
import { fixtureScope, render } from '#/test/render'
import { serverQueryKey } from '#/queries/scope'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { deferred } from '#/test/deferred'
import type { SettingsSectionId } from '#/navigation/app-route'
import { Settings } from './Settings'
import { POLL_MS as CODEX_POLL_MS, resetCodexQueue } from '#/components/agents/useChatGPTSignIn'
import {
  claudeChanged,
  claudeRead,
  codexEnded,
  codexPending,
  codexStarted,
  codexState,
  credentialClient,
  loginId,
  revision,
  sentCalls,
} from '#/test/credential-api'
import { POLL_LIMIT_MS, POLL_MS } from '#/components/agents/useProviderStatus'
import { agentSettings, agentSettingsUpdate } from '#/test/agent-settings'
import { builtinModelCatalog } from '#/test/model-catalog'

// Readiness says whether this profile's sessions have web access; each test sets it.
const readiness = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  let web: 'available' | 'unavailable' | undefined = 'available'
  return {
    get: () => web,
    set(next: typeof web) {
      web = next
      listeners.forEach((listener) => listener())
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
})
vi.mock('#/debug/useReadiness', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useReadiness: () => {
      const web = useSyncExternalStore(readiness.subscribe, readiness.get)
      return { data: web ? { web } : undefined }
    },
  }
})

const initialSelection = {
  provider: 'claude',
  authentication: 'subscription',
  model: 'sonnet',
} as const
const initial: AgentSettingsDto = agentSettings('7', {
  provider: 'claude',
  authentication: 'subscription',
  model: 'sonnet',
})

function client() {
  // The sign-in dialogs go through a real agents client, which checks each reply against the contract.
  const credentials = credentialClient((...request) => send(...request))
  const api = {
    settings: vi.fn(async () => initial),
    saveSettings: vi.fn(
      async ({
        expected_revision: _,
        ...fields
      }: AgentSettingsUpdateDto): Promise<AgentSettingsDto> => ({
        ...fields,
        revision: '8',
      }),
    ),
    // The meter reads the server's totals, which count sessions on no page this list holds.
    sessions: vi.fn(async (): Promise<AgentSessionListDto> =>
      sessionList({
        sessions: [sessionRow({ state: 'running', occupies_lane: true })],
        totals: { slots_in_use: 3, queued: 1, waiting: 0 },
        paused_batch_ids: [],
      }),
    ),
    failure: vi.fn(),
    pause: vi.fn(),
    pauseAll: vi.fn(async (paused: boolean) => ({ paused, batch_ids: [] })),
    deliverInstructions: vi.fn(),
    providerStatus: vi.fn<(options?: { refresh?: boolean }) => Promise<ProviderStatusDto>>(
      async () => providerStatus(),
    ),
    // The server answers each provider's list for its saved sign-in method.
    modelCatalog: vi.fn(async () => {
      // The newest save, else what the settings read answers, without counting as a read.
      const saved =
        api.saveSettings.mock.results.at(-1)?.value ?? api.settings.getMockImplementation()?.()
      return builtinModelCatalog(await (saved ?? initial))
    }),
    claudeCredential: credentials.claudeCredential,
    changeClaudeCredential: credentials.changeClaudeCredential,
    codexSignIn: credentials.codexSignIn,
    codexSignInStatus: credentials.codexSignInStatus,
  }
  return api
}

/** The read-only status: a saved Claude token and Codex signed out, unless a test says otherwise. */
function providerStatus(overrides: Partial<ProviderStatusDto> = {}): ProviderStatusDto {
  return {
    claude: { state: 'saved', saved_at: null, checked_at: CHECKED_AT, last_sign_in_failure: null },
    codex: codex('signed_out'),
    read_at: '2026-11-24T05:00:00.000Z',
    ...overrides,
  }
}

const CHECKED_AT = '2026-11-24T05:00:00.000Z'

/** A known Codex state, checked at `checkedAt`, with a newer check running when `refreshing`. */
function codex(
  state: 'signed_in' | 'signing_in' | 'signed_out',
  { checkedAt = CHECKED_AT, refreshing = false } = {},
): ProviderStatusDto['codex'] {
  return { state, checked_at: checkedAt, refreshing, last_sign_in_failure: null }
}

const notSaved: ProviderStatusDto['claude'] = {
  state: 'not_saved',
  checked_at: CHECKED_AT,
  last_sign_in_failure: null,
}

/** What each status read asked for: a fresh check, or the last result. */
function refreshes(api: Api) {
  return api.providerStatus.mock.calls.map(([options]) => options?.refresh === true)
}

type Api = ReturnType<typeof client>

/** Settings with its section held in state, as the route would hold it. */
function Harness({ api, dirty }: { api: Api; dirty?: (value: boolean) => void }) {
  const [section, setSection] = useState<SettingsSectionId>('agents')
  const queryClient = useQueryClient()

  return (
    <>
      <button
        onClick={() =>
          void queryClient.refetchQueries({
            queryKey: serverQueryKey(fixtureScope, 'agent-settings'),
          })
        }
      >
        Read settings again
      </button>
      <button onClick={() => setSection('inventree')}>Leave Agents</button>
      <button onClick={() => setSection('agents')}>Return to Agents</button>
      <Settings
        section={section}
        returnTo={undefined}
        agents={api as unknown as ReturnType<typeof agentsClient>}
        onDirtyChange={dirty ?? vi.fn()}
        replaceSubsection={vi.fn()}
      />
    </>
  )
}

/** Settings already cached from an earlier visit. */
function Primed({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  useState(() => queryClient.setQueryData(serverQueryKey(fixtureScope, 'agent-settings'), initial))
  return children
}

async function renderAgents(api = client(), dirty?: (value: boolean) => void, ready = 'Claude') {
  render(<Harness api={api} dirty={dirty} />)
  if (ready === 'Claude') {
    await screen.findByRole('group', { name: 'Claude' })
  } else {
    await screen.findByRole('textbox', { name: ready })
  }
  return api
}

/** A provider card's status pill describes the card. */
function expectCard(provider: 'Claude' | 'Codex', status: string) {
  expect(screen.getByRole('group', { name: provider })).toHaveAccessibleDescription(status)
}

/** Opens a card's sign-in help, leaving any other open one closed, and answers its panel. */
function signInHelp(provider: 'Claude' | 'Codex') {
  const label = `About ${provider}’s sign-in`
  fireEvent.click(screen.getByRole('button', { name: label }))
  return within(screen.getByRole('dialog', { name: label }))
}

const unreachable: ProviderStatusDto['codex'] = {
  state: 'unknown',
  reason: 'vm_unreachable',
  last_sign_in_failure: null,
}

/** The intake API's credential routes, as the sign-in dialogs' client reaches them. */
let send: Mock<typeof fetch>
/** Any request sent around the client; nothing on this page sends one. */
let globalFetch: Mock<typeof fetch>

beforeEach(() => {
  readiness.set('available')
  send = vi.fn<typeof fetch>()
  globalFetch = vi.fn<typeof fetch>()
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('fetch', globalFetch)
})

afterEach(() => {
  resetCodexQueue()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('provider cards read their sign-in status from the agent VM', () => {
  test('on opening, each card shows its status with no key asked for and no Not checked', async () => {
    const api = await renderAgents()
    await waitFor(() => expectCard('Claude', 'Token saved'))
    expectCard('Codex', 'Not signed in')
    expect(screen.queryByText('Not checked')).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/management key/)).not.toBeInTheDocument()
    expect(api.providerStatus).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  test('Checking… while the first read runs', async () => {
    const api = client()
    api.providerStatus.mockImplementation(() => new Promise<ProviderStatusDto>(() => {}))
    await renderAgents(api)
    expectCard('Claude', 'Checking…')
    expectCard('Codex', 'Checking…')
  })

  test('an unreachable VM reads as unknown with its reason, never as signed out', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({
        claude: { state: 'unknown', reason: 'vm_unreachable', last_sign_in_failure: null },
        codex: { state: 'unknown', reason: 'vm_unreachable', last_sign_in_failure: null },
      }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Can’t reach the agent VM'))
    expectCard('Codex', 'Can’t reach the agent VM')
    expect(screen.queryByText('No token')).not.toBeInTheDocument()
    expect(screen.queryByText('Not signed in')).not.toBeInTheDocument()
  })

  test('each provider’s status stands alone: one busy, the other known', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: { state: 'unknown', reason: 'busy', last_sign_in_failure: null } }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Agent VM busy'))
    expectCard('Claude', 'Token saved')
  })

  test.each([
    ['guest_outdated', 'Agent VM needs an update'],
    ['timeout', 'Status timed out'],
  ] as const)('%s reads as %s', async (reason, word) => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: { state: 'unknown', reason, last_sign_in_failure: null } }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', word))
  })

  test('a status still being read in the VM reads as Checking…, not as a failure', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({
        codex: { state: 'unknown', reason: 'checking', last_sign_in_failure: null },
      }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Token saved'))
    expectCard('Codex', 'Checking…')
  })

  test('the sign-in help says when the VM last checked Codex, and the card stays quiet', async () => {
    const api = client()
    const twoMinutesAgo = new Date(Date.now() - 2 * 60_000).toISOString()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_in', { checkedAt: twoMinutesAgo }) }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const card = within(screen.getByRole('group', { name: 'Codex' }))
    expect(card.queryByText(/^Checked/)).not.toBeInTheDocument()
    expect(card.queryByText('Checking…')).not.toBeInTheDocument()
    expect(signInHelp('Codex').getByText(/^Checked/)).toHaveTextContent('Checked 2 minutes ago')
    // Claude is read on every request, so its help says nothing of when.
    expect(signInHelp('Claude').queryByText(/^Checked/)).not.toBeInTheDocument()
  })

  test('a check time ahead of the browser’s clock reads as just now, never in the future', async () => {
    const api = client()
    const ahead = new Date(Date.now() + 3 * 60_000).toISOString()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_in', { checkedAt: ahead }) }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    expect(signInHelp('Codex').getByText(/^Checked/)).toHaveTextContent('Checked just now')
  })

  test('a first check the VM is still making is read again until it lands', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus
      .mockResolvedValueOnce(
        providerStatus({
          codex: { state: 'unknown', reason: 'checking', last_sign_in_failure: null },
        }),
      )
      .mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Checking…'))
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    await waitFor(() => expectCard('Codex', 'Signed in'))
    // Settled: nothing more is read.
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 5))
    expect(refreshes(api)).toEqual([false, false])
  })
  test('Check again shows only where the status couldn’t be read, asks for a fresh check and reads until it lands', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: unreachable }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Can’t reach the agent VM'))
    const card = within(screen.getByRole('group', { name: 'Codex' }))
    // Claude's status was read, so its card offers no check.
    expect(
      within(screen.getByRole('group', { name: 'Claude' })).queryByRole('button', {
        name: 'Check again',
      }),
    ).not.toBeInTheDocument()

    // The VM answers at once with the last check, and says a newer one is running.
    const earlier = new Date(Date.now() - 5 * 60_000).toISOString()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_in', { checkedAt: earlier, refreshing: true }) }),
    )
    fireEvent.click(card.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(card.getByText('Checking…')).toBeVisible())
    expect(card.getByRole('status')).toHaveTextContent('Checking Codex sign-in…')
    expectCard('Codex', 'Signed in')
    expect(
      within(screen.getByRole('group', { name: 'Claude' })).queryByText(/Checking…/),
    ).not.toBeInTheDocument()

    const now = new Date().toISOString()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_in', { checkedAt: now }) }),
    )
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    await waitFor(() => expect(card.queryByText('Checking…')).not.toBeInTheDocument())
    // A screen reader hears the outcome too.
    expect(card.getByRole('status')).toHaveTextContent('Codex checked: Signed in')
    expect(card.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument()
    // Only Check again asked for a fresh check; the reads after it ask for the result.
    expect(refreshes(api)).toEqual([false, true, false])
  })

  test('reading until a check lands stops after a while', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: unreachable }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Can’t reach the agent VM'))
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_out', { refreshing: true }) }),
    )
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Codex' })).getByRole('button', {
        name: 'Check again',
      }),
    )
    await act(() => vi.advanceTimersByTimeAsync(POLL_LIMIT_MS + POLL_MS * 3))
    const asked = api.providerStatus.mock.calls.length
    expect(asked).toBeLessThanOrEqual(2 + POLL_LIMIT_MS / POLL_MS + 1)
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 10))
    expect(api.providerStatus.mock.calls.length).toBe(asked)
    // Polling has given up, so the card no longer says a check is running.
    expect(
      within(screen.getByRole('group', { name: 'Codex' })).queryByText('Checking…'),
    ).not.toBeInTheDocument()
  })
  test('a read that fails while waiting for a check ends the wait', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValueOnce(providerStatus({ codex: unreachable }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Can’t reach the agent VM'))
    api.providerStatus
      .mockResolvedValueOnce(providerStatus({ codex: codex('signed_out', { refreshing: true }) }))
      .mockRejectedValue(new IntakeRequestError(503, 'unavailable'))
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Codex' })).getByRole('button', {
        name: 'Check again',
      }),
    )
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    await waitFor(() => expectCard('Codex', 'Status unavailable'))
    const asked = api.providerStatus.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 10))
    expect(api.providerStatus.mock.calls.length).toBe(asked)
  })

  test('a first check that never finishes within the wait reads as timed out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({
        codex: { state: 'unknown', reason: 'checking', last_sign_in_failure: null },
      }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Checking…'))
    await act(() => vi.advanceTimersByTimeAsync(POLL_LIMIT_MS + POLL_MS * 2))
    await waitFor(() => expectCard('Codex', 'Status timed out'))
    expect(
      within(screen.getByRole('group', { name: 'Codex' })).getByRole('status'),
    ).toHaveTextContent('Codex check didn’t finish in time')
    const asked = api.providerStatus.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 10))
    expect(api.providerStatus.mock.calls.length).toBe(asked)
  })

  test('a failed status read shows the status as unavailable, never signed out', async () => {
    const api = client()
    api.providerStatus.mockRejectedValue(new IntakeRequestError(503, 'unavailable'))
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Status unavailable'))
    expectCard('Codex', 'Status unavailable')
  })

  test('the last session’s sign-in failure shows on the credential row, apart from the pill', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({
        claude: {
          state: 'saved',
          saved_at: null,
          checked_at: CHECKED_AT,
          last_sign_in_failure: {
            attempt_id: '70000000-0000-4000-8000-000000000007',
            failure_id: '71000000-0000-4000-8000-000000000007',
            failed_at: '2026-11-24T04:00:00.000Z',
          },
        },
      }),
    )
    await renderAgents(api)
    const claude = within(screen.getByRole('group', { name: 'Claude' }))
    expect(await claude.findByText(/Session sign-in failed/)).toBeVisible()
    expectCard('Claude', 'Token saved')
    expect(
      within(screen.getByRole('group', { name: 'Codex' })).queryByText(/sign-in failed/),
    ).not.toBeInTheDocument()
  })

  test('a subscription session’s failed sign-in is not shown against an API key', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({
        claude: {
          state: 'saved',
          saved_at: null,
          checked_at: CHECKED_AT,
          last_sign_in_failure: {
            attempt_id: '70000000-0000-4000-8000-000000000007',
            failure_id: '71000000-0000-4000-8000-000000000007',
            failed_at: '2026-11-24T04:00:00.000Z',
          },
        },
      }),
    )
    await renderAgents(api)
    const claude = within(screen.getByRole('group', { name: 'Claude' }))
    expect(await claude.findByText(/Session sign-in failed/)).toBeVisible()

    fireEvent.click(claude.getByRole('button', { name: 'API key' }))
    expect(claude.queryByText(/Session sign-in failed/)).not.toBeInTheDocument()

    fireEvent.click(claude.getByRole('button', { name: 'Subscription' }))
    expect(claude.getByText(/Session sign-in failed/)).toBeVisible()
  })
})

const TOKEN_VERSION = '81000000000040008000000000000001'
const KEY_VERSION = '82000000000040008000000000000002'

/**
 * The versions in use on a VM profile: a Claude token and key, and nothing chosen for Codex. With
 * no row for a method the server answers `unknown` and no version
 * (`intake-server/src/agents/credentials/credential-status.service.ts`, `project`). A key the
 * guest couldn't check keeps both its times
 * (`intake-server/src/agents/shared-vm/credentials/api-key.ts`, `status`).
 */
function versionsInUse(
  key: 'saved' | 'refused' | 'unknown',
): NonNullable<ProviderStatusDto['credentials']> {
  const none = { state: 'unknown', version_id: null, saved_at: null, checked_at: null } as const
  return {
    claude: {
      subscription: TOKEN_VERSION,
      api_key: {
        state: key,
        version_id: KEY_VERSION,
        saved_at: CHECKED_AT,
        checked_at: CHECKED_AT,
      },
    },
    codex: { api_key: none },
  }
}

describe('a provider card follows the sign-in method it shows', () => {
  test('on API key the pill and the credential row describe the key, and the token dialog is not offered', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Token saved'))
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    const row = within(card.getByRole('group', { name: 'Claude credential' }))
    expect(row.getByRole('button', { name: 'Subscription token…' })).toBeVisible()
    expect(row.queryByText(/Refused/)).not.toBeInTheDocument()

    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    expectCard('Claude', 'Key rejected')
    expect(row.getByText(/^Refused ·/)).toBeVisible()
    expect(row.queryByRole('button', { name: 'Subscription token…' })).not.toBeInTheDocument()
    // A refused key is a known answer, so there is nothing to check again.
    expect(row.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument()

    // The draft's method decides, before any save: back on Subscription the token shows again.
    fireEvent.click(card.getByRole('button', { name: 'Subscription' }))
    expectCard('Claude', 'Token saved')
    expect(row.getByRole('button', { name: 'Subscription token…' })).toBeVisible()
    expect(api.saveSettings).not.toHaveBeenCalled()
  })

  test('with nothing chosen for a method, the card says so and offers no check', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Codex' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Codex', 'No key chosen'))
    expect(card.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument()
  })

  test('with nothing chosen and the VM out of reach, the key reads as unreachable, not absent', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: unreachable, credentials: versionsInUse('saved') }),
    )
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Codex' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Codex', 'Can’t reach the agent VM'))
    expect(card.getByRole('button', { name: 'Check again' })).toBeVisible()
  })

  test('the sign-in help repeats the status and the row’s notes in full', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Claude', 'Key rejected'))

    const help = signInHelp('Claude')
    expect(help.getByText('Status: Key rejected')).toBeVisible()
    expect(help.getByText(/^Refused/)).toBeVisible()
  })

  test('focus on Check again moves to the sign-in help when the check stops failing', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('unknown') }))
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Claude', 'Key not checked'))
    const again = card.getByRole('button', { name: 'Check again' })
    again.focus()

    const fresh = deferred<ProviderStatusDto>()
    api.providerStatus.mockReturnValue(fresh.promise)
    fireEvent.click(again)

    // It stays focusable while its read runs, and a second press asks for nothing more.
    await waitFor(() => expect(again).toHaveAttribute('aria-disabled', 'true'))
    expect(again).toBeEnabled()
    expect(again).toHaveFocus()
    const asked = api.providerStatus.mock.calls.length
    fireEvent.click(again)
    expect(api.providerStatus).toHaveBeenCalledTimes(asked)

    fresh.resolve(providerStatus({ credentials: versionsInUse('saved') }))
    await waitFor(() => expectCard('Claude', 'Key saved'))
    expect(card.getByRole('button', { name: 'About Claude’s sign-in' })).toHaveFocus()
  })

  test('Check again on a key the VM couldn’t check asks for a fresh status read', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('unknown') }))
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Claude', 'Key not checked'))

    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    fireEvent.click(card.getByRole('button', { name: 'Check again' }))

    await waitFor(() => expectCard('Claude', 'Key saved'))
    expect(refreshes(api)).toContain(true)
    expect(api.providerStatus).toHaveBeenCalledWith({ refresh: true, credentials: true })
    expect(card.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument()
  })

  test.each([
    ['both signed in', providerStatus({ codex: codex('signed_in') })],
    ['the VM out of reach', providerStatus({ codex: unreachable })],
    ['a Codex check running', providerStatus({ codex: codex('signed_in', { refreshing: true }) })],
    ['keys in use', providerStatus({ credentials: versionsInUse('refused') })],
  ])('each card keeps its four rows with %s', async (_state, answer) => {
    const api = client()
    api.providerStatus.mockResolvedValue(answer)
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Token saved'))

    for (const provider of ['Claude', 'Codex'] as const) {
      for (const method of ['Subscription', 'API key']) {
        const card = within(screen.getByRole('group', { name: provider }))
        fireEvent.click(card.getByRole('button', { name: method }))
        expect(card.getByRole('switch', { name: 'On' })).toBeVisible()
        expect(card.getByRole('group', { name: `${provider} sign-in` })).toBeVisible()
        expect(card.getByRole('group', { name: `${provider} credential` })).toBeVisible()
        expect(card.getByRole('group', { name: 'Default model and effort' })).toBeVisible()
        // Detail sits behind the help buttons: no saved or checked time is printed on the card.
        expect(card.queryByText(/^(Saved|Checked) /)).not.toBeInTheDocument()
      }
    }
  })
})

describe('sign-in dialogs update the card', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    // The dialogs reach the VM only through the intake API client, never a fetch of their own.
    expect(globalFetch).not.toHaveBeenCalled()
    for (const call of sentCalls(send)) {
      expect(call.path).toMatch(/^\/api\/v1\/agents\/credentials\//)
    }
  })

  /** The dialog shown, after checking it asks for no management key. */
  function dialogWithoutKey() {
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByLabelText(/management key/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/management key/i)).not.toBeInTheDocument()
    return dialog
  }

  test('removing the token in its dialog shows No token once the VM confirms, then asks the VM afresh', async () => {
    const api = client()
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Token saved'))
    send
      .mockResolvedValueOnce(claudeRead(true, 1))
      .mockResolvedValueOnce(claudeChanged('removed', 2))
    api.providerStatus.mockResolvedValue(providerStatus({ claude: notSaved }))
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    dialogWithoutKey()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove token' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expectCard('Claude', 'No token')
    expect(sentCalls(send)).toEqual([
      { method: 'GET', path: '/api/v1/agents/credentials/claude', body: undefined },
      {
        method: 'POST',
        path: '/api/v1/agents/credentials/claude',
        body: { idempotency_key: expect.any(String), action: 'remove', revision: revision(1) },
      },
    ])
    // The change asks for a fresh read at once, which the server never answers from before it.
    await waitFor(() => expect(refreshes(api)).toEqual([false, true]))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expectCard('Claude', 'No token')
  })

  test('a read asked for before the change’s fresh read never replaces what the VM confirmed', async () => {
    const api = client()
    const cache = createServerQueryClient()
    render(<Harness api={api} />, { cache })
    await waitFor(() => expectCard('Claude', 'Token saved'))
    send
      .mockResolvedValueOnce(claudeRead(true, 1))
      .mockResolvedValueOnce(claudeChanged('removed', 2))
    // The change's fresh read doesn't answer yet.
    api.providerStatus.mockImplementationOnce(() => new Promise<ProviderStatusDto>(() => {}))
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove token' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const removedAt = Date.now()
    // A slow read asked for before the change answers last, with the VM as it was before.
    act(() => {
      cache.setQueryData(serverQueryKey(fixtureScope, 'provider-status'), {
        status: providerStatus(),
        requestedAt: removedAt - 1000,
      })
    })
    await act(() => vi.advanceTimersByTimeAsync(10))
    expectCard('Claude', 'No token')
  })

  test('leaving before the change’s fresh read answers keeps the confirmed change until it does', async () => {
    const api = await renderAgents()
    await waitFor(() => expectCard('Claude', 'Token saved'))
    send
      .mockResolvedValueOnce(claudeRead(true, 1))
      .mockResolvedValueOnce(claudeChanged('removed', 2))
    const fresh = deferred<ProviderStatusDto>()
    api.providerStatus.mockImplementationOnce(() => fresh.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove token' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Leave Agents' }))
    fireEvent.click(screen.getByRole('button', { name: 'Return to Agents' }))
    await screen.findByRole('group', { name: 'Claude' })
    // The cached read from before the change still says a token is saved; the card doesn't.
    await act(() => vi.advanceTimersByTimeAsync(10))
    expectCard('Claude', 'No token')
    await act(async () => fresh.resolve(providerStatus({ claude: notSaved })))
    expectCard('Claude', 'No token')
    expect(refreshes(api)).toContain(true)
  })

  test('a first read still running at a sign-in change is replaced by a fresh one', async () => {
    const api = client()

    let answer: (value: ProviderStatusDto) => void = () => undefined

    api.providerStatus.mockImplementationOnce(
      () => new Promise<ProviderStatusDto>((resolve) => (answer = resolve)),
    )
    await renderAgents(api)
    expectCard('Codex', 'Checking…')
    send
      .mockResolvedValueOnce(codexState('disconnected'))
      .mockResolvedValueOnce(codexStarted(1))
      .mockResolvedValueOnce(codexPending(1))
      .mockResolvedValueOnce(codexPending(1))
      .mockResolvedValueOnce(codexEnded(1))
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signing_in') }))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    // A start is a sign-in change, so the card asks the VM afresh.
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    await act(() => vi.advanceTimersByTimeAsync(10))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(refreshes(api)).toContain(true))
    await act(async () => answer(providerStatus()))
    await waitFor(() => expectCard('Codex', 'Signing in'))
  })

  test('a Codex sign-in the dialog confirmed stays Signed in while the VM’s check runs', async () => {
    const api = await renderAgents()
    await waitFor(() => expectCard('Codex', 'Not signed in'))
    send
      .mockResolvedValueOnce(codexState('disconnected'))
      .mockResolvedValueOnce(codexStarted(1))
      .mockResolvedValueOnce(codexPending(1))
      .mockResolvedValueOnce(codexState('connected'))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    // After the sign-in the VM has no check yet, so it answers checking.
    api.providerStatus.mockResolvedValue(
      providerStatus({
        codex: { state: 'unknown', reason: 'checking', last_sign_in_failure: null },
      }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByText('TEST-CODE')).toBeVisible()
    await act(() => vi.advanceTimersByTimeAsync(3000))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(refreshes(api)).toContain(true))
    const card = within(screen.getByRole('group', { name: 'Codex' }))
    expectCard('Codex', 'Signed in')
    expect(card.getByText('Checking…')).toBeVisible()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    await waitFor(() => expect(card.queryByText('Checking…')).not.toBeInTheDocument())
    expectCard('Codex', 'Signed in')
  })

  test('a settled change never comes back on a later Check again', async () => {
    const api = client()
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Token saved'))
    send
      .mockResolvedValueOnce(claudeRead(true, 1))
      .mockResolvedValueOnce(claudeChanged('removed', 2))
    // The change's own fresh read can't reach the VM, which settles the change.
    const lost: ProviderStatusDto['claude'] = {
      state: 'unknown',
      reason: 'vm_unreachable',
      last_sign_in_failure: null,
    }
    api.providerStatus.mockResolvedValue(providerStatus({ claude: lost }))
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove token' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expectCard('Claude', 'Can’t reach the agent VM'))
    // A token saved elsewhere since, which Check again reads: the removal doesn't show again.
    const claude = within(screen.getByRole('group', { name: 'Claude' }))
    const fresh = deferred<ProviderStatusDto>()
    api.providerStatus.mockImplementationOnce(() => fresh.promise)
    fireEvent.click(claude.getByRole('button', { name: 'Check again' }))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expectCard('Claude', 'Can’t reach the agent VM')
    await act(async () => fresh.resolve(providerStatus()))
    await waitFor(() => expectCard('Claude', 'Token saved'))
  })

  test('a late answer to an older dialog keeps a newer confirmed change', async () => {
    const api = client()
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Token saved'))
    const late = deferred<Response>()
    // The reopened dialog's read can go before the first dialog's save, so replies go by method.
    const changes = [late.promise, Promise.resolve(claudeChanged('removed', 3))]
    send.mockImplementation(async (_input, init) =>
      init?.method === 'POST' ? changes.shift()! : claudeRead(true, 1),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    await screen.findByText('A token is saved.')
    fireEvent.change(screen.getByLabelText('Subscription token'), {
      target: { value: 'sk-ant-oat01-abcdefghijklmnop' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Replace token' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    api.providerStatus.mockResolvedValue(providerStatus({ claude: notSaved }))
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove token' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expectCard('Claude', 'No token')
    await act(async () => late.resolve(claudeChanged('saved', 2)))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expectCard('Claude', 'No token')
  })

  test('the Codex dialog closes once the VM confirms the account, and the card says Signed in', async () => {
    const api = await renderAgents()
    await waitFor(() => expectCard('Codex', 'Not signed in'))
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    send
      .mockResolvedValueOnce(codexState('disconnected'))
      .mockResolvedValueOnce(codexStarted(1))
      .mockResolvedValueOnce(codexPending(1))
      .mockResolvedValueOnce(codexState('connected'))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    dialogWithoutKey()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByText('TEST-CODE')).toBeVisible()
    await act(() => vi.advanceTimersByTimeAsync(3000))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expectCard('Codex', 'Signed in')
  })

  test('closing the Codex dialog mid-sign-in has the card read the VM again, not the dialog', async () => {
    const api = client()
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Not signed in'))
    send
      .mockResolvedValueOnce(codexState('disconnected'))
      .mockResolvedValueOnce(codexStarted(1))
      .mockResolvedValueOnce(codexPending(1))
      .mockResolvedValueOnce(codexPending(1))
      .mockResolvedValueOnce(codexEnded(1))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByText('TEST-CODE')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await act(() => vi.advanceTimersByTimeAsync(10))
    const key = expect.any(String)
    expect(sentCalls(send)).toEqual([
      { method: 'POST', path: CODEX_STATUS, body: { idempotency_key: key } },
      { method: 'POST', path: CODEX, body: { idempotency_key: key, action: 'start' } },
      { method: 'POST', path: CODEX_STATUS, body: { idempotency_key: key, login_id: loginId(1) } },
      { method: 'POST', path: CODEX_STATUS, body: { idempotency_key: key, login_id: loginId(1) } },
      {
        method: 'POST',
        path: CODEX,
        body: { idempotency_key: key, action: 'cancel', login_id: loginId(1) },
      },
    ])
    // Every call, the final poll included, has its own idempotency key.
    const keys = sentCalls(send).map(({ body }) => body?.idempotency_key)
    expect(new Set(keys).size).toBe(keys.length)
    api.providerStatus.mockResolvedValue(providerStatus())
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    await waitFor(() => expectCard('Codex', 'Not signed in'))
    expect(refreshes(api)).toContain(true)
  })

  test('a Codex sign-in has no key to edit, keeps polling until closed, and the card reads the VM', async () => {
    const api = client()
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Not signed in'))
    send.mockImplementation(pendingSignIn)
    // The VM reports the sign-in under way; the card shows that, whatever the dialog last read.
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signing_in') }))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByText('TEST-CODE')).toBeVisible()
    dialogWithoutKey()

    // The card sits behind the open dialog, so it is out of the accessibility tree until it closes.
    const card = () => screen.getByRole('group', { name: 'Codex', hidden: true })

    await waitFor(() => expect(card()).toHaveAccessibleDescription('Signing in'))
    await act(() => vi.advanceTimersByTimeAsync(CODEX_POLL_MS * 3))

    const polls = () =>
      sentCalls(send).filter(
        ({ path, body }) => path === CODEX_STATUS && body?.login_id === loginId(1),
      ).length

    // The first poll after the start, then one each interval.
    expect(polls()).toBeGreaterThanOrEqual(4)
    expect(screen.getByText('TEST-CODE')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await act(() => vi.advanceTimersByTimeAsync(10))
    const sentAtClose = send.mock.calls.length
    expect(sentCalls(send).at(-1)?.body).toEqual({
      idempotency_key: expect.any(String),
      action: 'cancel',
      login_id: loginId(1),
    })
    await act(() => vi.advanceTimersByTimeAsync(CODEX_POLL_MS * 3))
    expect(send).toHaveBeenCalledTimes(sentAtClose)
    expectCard('Codex', 'Signing in')
  })

  test('leaving the section while signing in finishes the sign-in once, and coming back polls nothing', async () => {
    send.mockImplementation(pendingSignIn)
    await renderAgents()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByText('TEST-CODE')).toBeVisible()
    // The page behind the dialog is inert; navigation still leaves the section.
    fireEvent.click(screen.getByText('Leave Agents'))
    await act(() => vi.advanceTimersByTimeAsync(9000))
    fireEvent.click(screen.getByRole('button', { name: 'Return to Agents' }))
    await screen.findByRole('group', { name: 'Claude' })
    await act(() => vi.advanceTimersByTimeAsync(9000))
    const actions = sentCalls(send).map(({ path, body }) =>
      path === CODEX_STATUS ? 'status' : body?.action,
    )
    // The opening read, the start, the poll that reads its code, then the final poll and cancel.
    expect(actions).toEqual(['status', 'start', 'status', 'status', 'cancel'])
  })

  test('after leaving and returning, a Codex command waits for the call still running', async () => {
    const first = deferred<Response>()
    send.mockReturnValueOnce(first.promise).mockResolvedValueOnce(codexState('disconnected'))
    await renderAgents()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(send).toHaveBeenCalledTimes(1)
    // The page behind the dialog is inert; navigation still leaves the section.
    fireEvent.click(screen.getByText('Leave Agents'))
    fireEvent.click(screen.getByRole('button', { name: 'Return to Agents' }))
    await screen.findByRole('group', { name: 'Claude' })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(send).toHaveBeenCalledTimes(1)
    await act(async () => first.resolve(codexState('disconnected')))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    await screen.findByRole('button', { name: 'Sign in with ChatGPT' })
  })

  test('a Codex call outlasting its deadline fails and frees the queue', async () => {
    // The client's deadline is an AbortSignal timeout, which the fake clock doesn't drive itself.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('Timed out.', 'TimeoutError')), ms)
      return controller.signal
    })
    send.mockImplementationOnce(
      (input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = input instanceof Request ? input.signal : init?.signal
          signal?.addEventListener('abort', () => reject(signal.reason))
        }),
    )
    send.mockResolvedValueOnce(codexState('disconnected'))
    await renderAgents()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(send).toHaveBeenCalledTimes(1)
    // Still waiting well past one guest RPC limit, then failing once the client's deadline passes.
    await act(() => vi.advanceTimersByTimeAsync(95_000))
    expect(screen.queryByRole('alert')).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(6_000))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t confirm the sign-in status',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await screen.findByRole('button', { name: 'Sign in with ChatGPT' })
    expect(send).toHaveBeenCalledTimes(2)
  })
})

const CODEX = '/api/v1/agents/credentials/codex'

const CODEX_STATUS = '/api/v1/agents/credentials/codex/status'

/** The Codex routes for a sign-in that stays pending: signed out until a start, then its login. */
async function pendingSignIn(...[input, init]: Parameters<typeof fetch>) {
  const [call] = sentCalls({ mock: { calls: [[input, init]] } })
  const started = sentCalls(send).some(({ body }) => body?.action === 'start')
  if (call.path === CODEX_STATUS) {
    return started ? codexPending(1) : codexState('disconnected')
  }
  if (call.body?.action === 'start') {
    return codexStarted(1)
  }
  return codexEnded(1)
}

/** A subsection's card, inside its region of the same name, to scope its own Save. */
const card = (name: string) => screen.getAllByRole('region', { name }).at(-1)!

/** Picks an option in a model picker, by searching for it first. */
function pick(picker: HTMLElement, option: string, search = option.split(' ').at(-1)!) {
  fireEvent.change(picker, { target: { value: search } })
  fireEvent.click(screen.getByRole('option', { name: option }))
}

/** Presses the page's Save, then waits for what it sent. */
async function saved(assertion: () => void) {
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Unsaved changes' })).getByRole('button', {
      name: 'Save changes',
    }),
  )
  await waitFor(assertion)
}

const bothOn = agentSettings(
  '7',
  { provider: 'claude', authentication: 'subscription', model: 'sonnet' },
  {
    providers: {
      claude: { enabled: true, authentication: 'subscription', default_model: 'sonnet' },
      codex: { enabled: true, authentication: 'api_key', default_model: 'gpt-6.1-sol' },
    },
    stage_selections: { research: { provider: 'codex', model: 'gpt-6-luna' } },
  },
)

test('a provider card’s switch, sign-in and default model save with the steps, in one request', async () => {
  const api = await renderAgents()
  const codex = screen.getByRole('group', { name: 'Codex' })
  fireEvent.click(within(codex).getByRole('switch', { name: 'On' }))
  fireEvent.click(within(codex).getByRole('button', { name: 'API key' }))
  expect(signInHelp('Codex').getByText('OPENAI_API_KEY')).toBeVisible()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  expect(screen.queryByLabelText('API key')).not.toBeInTheDocument()
  // Codex's API-key list isn't read until the switch saves, so the ID is typed.
  pick(
    screen.getByRole('combobox', { name: 'Research' }),
    'Use “gpt-6.1-sol” with Codex',
    'gpt-6.1-sol',
  )
  pick(
    within(codex).getByRole('combobox', { name: 'Default model' }),
    'Use “gpt-6-luna” with Codex',
    'gpt-6-luna',
  )
  await saved(() =>
    expect(api.saveSettings).toHaveBeenCalledWith(
      agentSettingsUpdate(
        '7',
        { provider: 'claude', authentication: 'subscription', model: 'sonnet' },
        {
          providers: {
            claude: { enabled: true, authentication: 'subscription', default_model: 'sonnet' },
            codex: { enabled: true, authentication: 'api_key', default_model: 'gpt-6-luna' },
          },
          stage_selections: { research: { provider: 'codex', model: 'gpt-6.1-sol' } },
        },
      ),
    ),
  )
  expect(api.saveSettings).toHaveBeenCalledTimes(1)
})

test('searching a step’s picker and picking Sonnet sets the step to Claude with it, and saves', async () => {
  const api = client()
  api.settings.mockResolvedValue(bothOn)
  await renderAgents(api)
  pick(screen.getByRole('combobox', { name: 'Research' }), 'Sonnet 5.5 claude-sonnet-5-5', 'son')
  await saved(() =>
    expect(api.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        stage_selections: { research: { provider: 'claude', model: 'claude-sonnet-5-5' } },
      }),
    ),
  )
})

test('a provider turned on with a default model picked in the same pause saves both', async () => {
  const api = client()
  api.settings.mockResolvedValue(
    agentSettings('7', initialSelection, {
      providers: {
        claude: { enabled: true, authentication: 'subscription', default_model: 'sonnet' },
        codex: { enabled: false, authentication: 'subscription', default_model: '' },
      },
    }),
  )
  await renderAgents(api)
  const codex = within(screen.getByRole('group', { name: 'Codex' }))
  pick(codex.getByRole('combobox', { name: 'Default model' }), 'GPT-6-Astra gpt-6-astra')
  fireEvent.click(codex.getByRole('switch', { name: 'On' }))
  expect(codex.getByRole('switch', { name: 'On' })).toBeChecked()
  await saved(() =>
    expect(api.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        providers: expect.objectContaining({
          codex: { enabled: true, authentication: 'subscription', default_model: 'gpt-6-astra' },
        }),
      }),
    ),
  )
  expect(api.saveSettings).toHaveBeenCalledTimes(1)
})

test('on/off settings are switches and the default provider is a two-option segmented control', async () => {
  await renderAgents()
  expect(screen.getAllByRole('switch', { name: 'On' })).toHaveLength(2)
  expect(screen.getByRole('switch', { name: 'Suggest tags for new batches' })).toBeVisible()
  expect(screen.getByRole('switch', { name: 'Allow public web pages' })).toBeVisible()
  expect(screen.getByRole('switch', { name: 'Parts · up to 250' })).toBeVisible()
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  const defaultProvider = within(screen.getAllByRole('group', { name: 'Default provider' }).at(-1)!)
  expect(defaultProvider.getAllByRole('button').map((option) => option.textContent)).toEqual([
    'Claude',
    'Codex',
  ])
})

test('turning a provider off keeps its steps on their choice, with a warning, and sends nothing', async () => {
  const api = client()
  api.settings.mockResolvedValue(bothOn)
  await renderAgents(api)
  const research = within(screen.getByRole('group', { name: 'Research' }))
  expect(research.getByText('Codex · GPT-6-Luna')).toBeVisible()
  fireEvent.click(
    within(screen.getByRole('group', { name: 'Codex' })).getByRole('switch', { name: 'On' }),
  )
  expect(research.getByText('Codex · GPT-6-Luna')).toBeVisible()
  expect(research.getByText('Codex is off. Choose another model or turn Codex on.')).toBeVisible()
  expect(
    within(screen.getAllByRole('group', { name: 'Default provider' }).at(-1)!).getByRole('button', {
      name: 'Codex',
    }),
  ).toHaveAttribute('aria-disabled', 'true')
  await new Promise((done) => setTimeout(done, 20))
  expect(api.saveSettings).not.toHaveBeenCalled()
})

test('on a fresh setup, the page is refused until a provider is on, and the text is kept', async () => {
  const api = client()
  api.settings.mockResolvedValue(agentSettings('0', null))
  await renderAgents(api, undefined, 'Instructions for every new batch')
  const instructions = screen.getByRole('textbox', { name: 'Instructions for every new batch' })
  fireEvent.change(instructions, { target: { value: 'Count reels by their labels.' } })
  await saved(() => expect(screen.getByText('Can’t save: 1 problem')).toBeVisible())
  expect(api.saveSettings).not.toHaveBeenCalled()
  expect(instructions).toHaveValue('Count reels by their labels.')
})

test('a save sends every subsection’s edit with the loaded values of the rest', async () => {
  const api = await renderAgents()
  const instructions = screen.getByRole('textbox', { name: 'Instructions for every new batch' })
  fireEvent.change(instructions, { target: { value: 'Count reels by their labels.' } })
  fireEvent.click(
    within(screen.getAllByRole('group', { name: 'Sessions at once' }).at(-1)!).getByRole('button', {
      name: 'One fewer',
    }),
  )
  await saved(() =>
    expect(api.saveSettings).toHaveBeenLastCalledWith(
      agentSettingsUpdate('7', initialSelection, {
        session_concurrency: 2,
        new_batch_instructions: 'Count reels by their labels.',
      }),
    ),
  )
  expect(instructions).toHaveValue('Count reels by their labels.')
})

test('a description style over 500 characters shows the limit, and Save refuses the page', async () => {
  const api = await renderAgents()
  const style = screen.getByRole('textbox', { name: 'Part description style' })
  fireEvent.change(style, { target: { value: 'x'.repeat(501) } })
  expect(screen.getByText(/501 of 500 characters: shorten it to save/)).toBeVisible()
  await saved(() => expect(screen.getByText('Can’t save: 1 problem')).toBeVisible())
  expect(api.saveSettings).not.toHaveBeenCalled()
  expect(style).toHaveValue('x'.repeat(501))
})

test('picking a model holds the navigation guard until its save confirms', async () => {
  const dirty = vi.fn()
  await renderAgents(client(), dirty)
  pick(
    within(screen.getByRole('group', { name: 'Claude' })).getByRole('combobox', {
      name: 'Default model',
    }),
    'Opus 5.5 claude-opus-5-5',
  )
  expect(dirty).toHaveBeenLastCalledWith(true, expect.any(Function))
  await saved(() => expect(dirty).toHaveBeenLastCalledWith(false, undefined))
})

test('a refresh never mixes into a draft, which is sent under the revision it was made over', async () => {
  const api = client()
  api.settings.mockResolvedValueOnce(bothOn).mockResolvedValue({
    ...bothOn,
    revision: '9',
    providers: {
      ...bothOn.providers,
      claude: { ...bothOn.providers.claude, enabled: false },
    },
    default_provider: 'codex',
    stage_selections: {},
  })
  api.saveSettings.mockRejectedValue(new IntakeRequestError(412, 'revision_conflict'))
  await renderAgents(api)
  const claude = within(screen.getByRole('group', { name: 'Claude' }))
  const codex = within(screen.getByRole('group', { name: 'Codex' }))
  pick(codex.getByRole('combobox', { name: 'Default model' }), 'GPT-6-Luna gpt-6-luna')
  fireEvent.click(screen.getByRole('button', { name: 'Read settings again' }))
  await waitFor(() => expect(api.settings).toHaveBeenCalledTimes(2))
  await new Promise((done) => setTimeout(done, 20))
  expect(claude.getByRole('switch', { name: 'On' })).toBeChecked()
  await saved(() =>
    expect(api.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({ expected_revision: '7' }),
    ),
  )
  // The edit now sits on the newer settings.
  expect(await screen.findByText(/Agent settings changed elsewhere at/)).toBeVisible()
  expect(claude.getByRole('switch', { name: 'On' })).not.toBeChecked()
  expect(codex.getByText('GPT-6-Luna')).toBeVisible()
})

test('an untouched page follows a newer read', async () => {
  const api = client()
  api.settings
    .mockResolvedValueOnce(initial)
    .mockResolvedValue({ ...initial, revision: '9', new_batch_instructions: 'Theirs' })
  await renderAgents(api)
  fireEvent.click(screen.getByRole('button', { name: 'Read settings again' }))
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
      'Theirs',
    ),
  )
  expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull()
})

test('after a failed read the forms stay closed over cached settings until a read succeeds', async () => {
  const api = client()
  api.settings.mockRejectedValueOnce(new Error('offline'))
  render(
    <Primed>
      <Harness api={api} />
    </Primed>,
  )
  expect(await screen.findByText(/Settings unavailable/)).toBeVisible()
  // The cached settings show read-only: nothing in them can be focused or edited.
  expect(
    screen.getByRole('textbox', { name: 'Instructions for every new batch' }).closest('[inert]'),
  ).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() =>
    expect(
      screen.getByRole('textbox', { name: 'Instructions for every new batch' }).closest('[inert]'),
    ).toBeNull(),
  )
})

test('a first visit shows each subsection’s skeleton, not a loading line, until the settings land', async () => {
  const api = client()
  const read = deferred<AgentSettingsDto>()
  api.settings.mockReturnValueOnce(read.promise)
  render(<Harness api={api} />)

  expect(screen.queryByText(/Loading saved settings|Waiting for the saved settings/)).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent('Loading')
  expect(screen.queryByRole('textbox', { name: 'Instructions for every new batch' })).toBeNull()

  await act(async () => {
    read.resolve(initial)
    await read.promise
  })
  expect(
    await screen.findByRole('textbox', { name: 'Instructions for every new batch' }),
  ).toBeVisible()
})

test('a return visit shows the cached settings read-only at once, and editable once read', async () => {
  const api = client()
  const read = deferred<AgentSettingsDto>()
  api.settings.mockReturnValueOnce(read.promise)
  render(
    <Primed>
      <Harness api={api} />
    </Primed>,
  )
  const cached = screen.getByRole('textbox', { name: 'Instructions for every new batch' })
  expect(cached.closest('[inert]')).not.toBeNull()
  expect(screen.getByText('Showing saved data while it updates')).toBeInTheDocument()

  await act(async () => {
    read.resolve(initial)
    await read.promise
  })
  await waitFor(() =>
    expect(
      screen.getByRole('textbox', { name: 'Instructions for every new batch' }).closest('[inert]'),
    ).toBeNull(),
  )
})

test('changing a sign-in and back leaves nothing unsaved', async () => {
  const dirty = vi.fn()
  await renderAgents(client(), dirty)
  const claude = within(screen.getByRole('group', { name: 'Claude' }))
  fireEvent.click(claude.getByRole('button', { name: 'API key' }))
  expect(dirty).toHaveBeenLastCalledWith(true, expect.any(Function))
  fireEvent.click(claude.getByRole('button', { name: 'Subscription' }))
  expect(dirty).toHaveBeenLastCalledWith(false, undefined)
  expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull()
})

test('a save answering after leaving Agents reports nothing more', async () => {
  const dirty = vi.fn()
  const api = client()

  let finish: (value: AgentSettingsDto) => void = () => undefined

  api.saveSettings.mockImplementation(
    () => new Promise<AgentSettingsDto>((resolve) => (finish = resolve)),
  )
  await renderAgents(api, dirty)
  fireEvent.change(screen.getByRole('textbox', { name: 'Instructions for every new batch' }), {
    target: { value: 'Mine' },
  })
  await saved(() => expect(api.saveSettings).toHaveBeenCalled())
  fireEvent.click(screen.getByRole('button', { name: 'Leave Agents' }))
  dirty.mockClear()
  await act(async () => {
    finish({ ...initial, revision: '8', new_batch_instructions: 'Mine' })
    await new Promise((done) => setTimeout(done, 20))
  })
  expect(dirty).not.toHaveBeenCalled()
})

test('Suggest tags for new batches saves with the page', async () => {
  const api = await renderAgents()
  fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
  await saved(() =>
    expect(api.saveSettings).toHaveBeenCalledWith(
      agentSettingsUpdate('7', initialSelection, { auto_tags_default: true }),
    ),
  )
})

test('editing a segmented control or the stepper reports unsaved input until the save confirms', async () => {
  const dirty = vi.fn()
  const api = await renderAgents(client(), dirty)
  fireEvent.click(
    within(screen.getAllByRole('group', { name: 'Web research' }).at(-1)!).getByRole('switch', {
      name: 'Allow public web pages',
    }),
  )
  expect(dirty).toHaveBeenLastCalledWith(true, expect.any(Function))
  fireEvent.click(
    within(screen.getAllByRole('group', { name: 'Sessions at once' }).at(-1)!).getByRole('button', {
      name: 'One more',
    }),
  )
  expect(dirty).toHaveBeenLastCalledWith(true, expect.any(Function))
  await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false, undefined))
})

test('the slot meter reads the agent sessions list and links to it', async () => {
  await renderAgents()

  expect(await screen.findByText('3 of 3 in use · 1 queued')).toBeVisible()
  expect(screen.getByRole('link', { name: 'See sessions' })).toHaveAttribute('href', '#agents')
})

test('Pause all agents uses the pause command the Agents page uses', async () => {
  const api = await renderAgents()
  fireEvent.click(await screen.findByRole('button', { name: 'Pause all agents' }))

  await waitFor(() => expect(api.pauseAll).toHaveBeenCalledWith(true))
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(2))
})

test('Pause all agents waits for a list read started after the last live hint, and is checked again when pressed', async () => {
  const api = client()
  const paused = await api.sessions()
  api.sessions.mockResolvedValue({ ...paused, paused_batch_ids: ['batch-a'] })
  const cache = createServerQueryClient()
  render(<Harness api={api} />, { cache })
  await screen.findByRole('group', { name: 'Claude' })
  const pause = await screen.findByRole('button', { name: 'Pause all agents' })
  const resume = screen.getByRole('button', { name: 'Resume all agents' })
  await waitFor(() => expect(pause).not.toHaveAttribute('aria-disabled'))
  const registry = freshReads(cache)
  const key = sessionListKey(fixtureScope, { filter: 'all' })

  // A hint arrives: during the reconciliation delay the settled read predates it.
  act(() => registry.noteHint())
  expect(pause).toHaveAttribute('aria-disabled', 'true')
  expect(pause).toHaveAccessibleDescription('Updating…')
  fireEvent.click(pause)
  expect(api.pauseAll).not.toHaveBeenCalled()

  // Reconciliation queued behind a read that started before the hint: that read is not enough.
  const before = deferred<AgentSessionListDto>()
  const list = await api.sessions()
  api.sessions.mockReturnValueOnce(before.promise)
  act(() => {
    void cache.refetchQueries({ queryKey: key })
  })
  act(() => registry.noteHint())
  await act(async () => {
    before.resolve(list)
    await before.promise
  })
  expect(pause).toHaveAttribute('aria-disabled', 'true')
  expect(resume).toHaveAttribute('aria-disabled', 'true')

  // The reconciliation's own read lands, and Pause all is available again.
  await act(async () => {
    await cache.invalidateQueries({ queryKey: key })
  })
  await waitFor(() => expect(pause).not.toHaveAttribute('aria-disabled'))

  // A hint between the last render and the press is caught when pressed.
  await act(async () => {
    registry.noteHint()
    pause.click()
    resume.click()
  })
  expect(api.pauseAll).not.toHaveBeenCalled()
  expect(screen.queryByText(/Pausing failed/)).not.toBeInTheDocument()
  expect(pause).toHaveAccessibleDescription('Updating…')

  await act(async () => {
    await cache.invalidateQueries({ queryKey: key })
  })
  await waitFor(() => expect(pause).not.toHaveAttribute('aria-disabled'))
  fireEvent.click(pause)
  await waitFor(() => expect(api.pauseAll).toHaveBeenCalledWith(true))
})

test('Resume all agents waits for a list read started after the last live hint', async () => {
  const api = client()
  const list = await api.sessions()
  api.sessions.mockResolvedValue({ ...list, paused_batch_ids: ['batch-a'] })
  const cache = createServerQueryClient()
  render(<Harness api={api} />, { cache })
  const resume = await screen.findByRole('button', { name: 'Resume all agents' })
  await waitFor(() => expect(resume).not.toHaveAttribute('aria-disabled'))

  act(() => freshReads(cache).noteHint())
  expect(resume).toHaveAccessibleDescription('Updating…')
  fireEvent.click(resume)
  expect(api.pauseAll).not.toHaveBeenCalled()

  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'agent-sessions') })
  })
  await waitFor(() => expect(resume).not.toHaveAttribute('aria-disabled'))
  fireEvent.click(resume)
  await waitFor(() => expect(api.pauseAll).toHaveBeenCalledWith(false))
})

test('the slot meter compares slot use with the saved limit, not an unsaved one', async () => {
  const api = await renderAgents()
  expect(await screen.findByText('3 of 3 in use · 1 queued')).toBeVisible()
  const sessions = screen.getAllByRole('group', { name: 'Sessions at once' }).at(-1)!
  fireEvent.click(within(sessions).getByRole('button', { name: 'One fewer' }))
  expect(screen.getByText('3 of 3 in use · 1 queued')).toBeVisible()

  await saved(() => expect(api.saveSettings).toHaveBeenCalled())
  expect(await screen.findByText('3 of 2 in use · 1 queued')).toBeVisible()
  expect(within(sessions).getByRole('status')).toHaveTextContent('2')
})

test('a settings read that was already running cannot replace a confirmed save', async () => {
  const api = client()

  let answerStale: (value: AgentSettingsDto) => void = () => undefined

  api.settings
    .mockResolvedValueOnce(initial)
    .mockImplementationOnce(() => new Promise((resolve) => (answerStale = resolve)))
  await renderAgents(api)
  expect(await screen.findByText('3 of 3 in use · 1 queued')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Read settings again' }))
  await waitFor(() => expect(api.settings).toHaveBeenCalledTimes(2))

  const sessions = screen.getAllByRole('group', { name: 'Sessions at once' }).at(-1)!
  fireEvent.click(within(sessions).getByRole('button', { name: 'One fewer' }))
  await saved(() => expect(api.saveSettings).toHaveBeenCalled())
  expect(await screen.findByText('3 of 2 in use · 1 queued')).toBeVisible()
  await act(async () => {
    answerStale(initial)
    await new Promise((done) => setTimeout(done, 20))
  })

  expect(screen.getByText('3 of 2 in use · 1 queued')).toBeVisible()
})

describe('Web research', () => {
  const publicPages = () => screen.getByRole('switch', { name: 'Allow public web pages' })

  const datasheets = () =>
    screen.getByRole('switch', { name: 'Prefer manufacturer datasheets over distributor pages' })

  test('both settings start on, explain provider search and save with the page', async () => {
    const api = await renderAgents()
    expect(publicPages()).toBeChecked()
    expect(datasheets()).toBeChecked()
    expect(screen.getByRole('group', { name: 'Web research' })).toHaveAccessibleDescription(
      /sessions in the VM.*Provider web search stays on either way/,
    )
    fireEvent.click(publicPages())
    await saved(() =>
      expect(api.saveSettings).toHaveBeenCalledWith(
        agentSettingsUpdate('7', initialSelection, {
          web: { public_pages: false, prefer_datasheets: true },
        }),
      ),
    )
  })

  test('a confirmed save re-reads the Processing reads and histories that say whether Start fresh is allowed', async () => {
    const cache = createServerQueryClient()
    const snapshot = serverQueryKey(fixtureScope, 'processing', 'batch-a')
    const page = serverQueryKey(fixtureScope, 'processing', 'batch-a', 'history', 'job', 'page')
    cache.setQueryData(snapshot, { cached: true })
    cache.setQueryData(page, { cached: true })
    const api = client()
    render(<Harness api={api} />, { cache })
    await screen.findByRole('group', { name: 'Claude' })
    expect(cache.getQueryState(snapshot)?.isInvalidated).toBe(false)

    fireEvent.click(publicPages())
    await saved(() => expect(api.saveSettings).toHaveBeenCalled())
    await waitFor(() => expect(cache.getQueryState(snapshot)?.isInvalidated).toBe(true))
    expect(cache.getQueryState(page)?.isInvalidated).toBe(true)
  })

  for (const saved of [
    { public_pages: false, prefer_datasheets: true },
    { public_pages: true, prefer_datasheets: false },
  ]) {
    test(`a profile without web access shows the saved ${JSON.stringify(saved)}, disabled`, async () => {
      readiness.set('unavailable')
      const user = userEvent.setup()
      const api = client()
      api.settings.mockResolvedValue({ ...initial, web: saved })
      await renderAgents(api)
      for (const [box, checked] of [
        [publicPages(), saved.public_pages],
        [datasheets(), saved.prefer_datasheets],
      ] as const) {
        expect(box).toHaveAttribute('aria-disabled', 'true')
        expect(box).toHaveAccessibleDescription(/no web access/)
        expect((box as HTMLInputElement).checked).toBe(checked)
        await user.click(box)
        expect((box as HTMLInputElement).checked).toBe(checked)
      }
      expect(within(card('Web research')).queryByRole('button', { name: 'Save' })).toBeNull()
      // These settings work elsewhere, so they don't claim to be coming later.
      expect(within(card('Web research')).getByText('Not for this profile')).toBeVisible()
      expect(within(card('Web research')).queryByText('Coming later')).toBeNull()
      expect(api.saveSettings).not.toHaveBeenCalled()
    })
  }

  test('a change made before readiness says there is no web access saves, and the disabled settings show it', async () => {
    readiness.set(undefined)
    const dirty = vi.fn()
    const api = await renderAgents(client(), dirty)
    fireEvent.click(publicPages())
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(true, expect.any(Function)))
    act(() => readiness.set('unavailable'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(publicPages()).not.toBeChecked())
    expect(publicPages()).toHaveAttribute('aria-disabled', 'true')
    expect(dirty).toHaveBeenLastCalledWith(false, undefined)
  })
})
