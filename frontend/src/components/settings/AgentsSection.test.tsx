import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { sessionList, sessionRow } from '#/test/agent-sessions'
import { sessionListKey } from '#/agents/session-list'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from 'vitest'
import type {
  AgentProviderId,
  AgentSessionListDto,
  AgentSettingsDto,
  AgentSettingsUpdateDto,
  ProviderCheckDto,
  ProviderCheckResultDto,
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
import {
  apiJson,
  CODEX_HOLD_STATUS,
  CODEX_HOLDS,
  codexHeld,
  codexStarted,
  credentialClient,
  held,
  holdId,
  HOLDS,
  RELEASE,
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
  // The credential dialogs go through a real agents client, which checks each reply against the contract.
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
    providerStatus: vi.fn<() => Promise<ProviderStatusDto>>(async () => providerStatus()),
    // The server answers for the version it was asked about (`provider-check.service.ts`).
    checkProvider: vi.fn(
      async (
        provider: AgentProviderId,
        check: ProviderCheckDto,
      ): Promise<ProviderCheckResultDto> => ({
        provider,
        ...check,
        // A ChatGPT sign-in's check runs on after the answer (`credential-command.ts`, `recheck`).
        result:
          provider === 'codex' && check.authentication === 'subscription' ? 'checking' : 'accepted',
      }),
    ),
    // The server answers each provider's list for its saved sign-in method.
    modelCatalog: vi.fn(async () => {
      // The newest save, else what the settings read answers, without counting as a read.
      const saved =
        api.saveSettings.mock.results.at(-1)?.value ?? api.settings.getMockImplementation()?.()
      return builtinModelCatalog(await (saved ?? initial))
    }),
    checkCredential: credentials.checkCredential,
    releaseCredential: credentials.releaseCredential,
    codexHoldCommand: credentials.codexHoldCommand,
    codexHoldStatus: credentials.codexHoldStatus,
  }
  return api
}

/** The read-only status: a saved Claude token and Codex signed out, unless a test says otherwise. */
/**
 * A VM profile's status. The server always sends such a profile its credential records, stamped
 * with the settings revision (`intake-server/src/agents/providers/provider-status.service.ts`,
 * `readProviderStatus`); a host profile's status passes `credentials: undefined`.
 */
function providerStatus(overrides: Partial<ProviderStatusDto> = {}): ProviderStatusDto {
  return {
    credentials: noneInUse(),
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

/** How many times the status has been read. */
function statusReads(api: Api) {
  return api.providerStatus.mock.calls.length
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
    expect(statusReads(api)).toBe(2)
  })
  test('Check again shows only where the status couldn’t be read, reads it again and reads until a check lands', async () => {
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
    // One read for Check again and one for the result. No version was known, so nothing was checked.
    expect(statusReads(api)).toBe(3)
    expect(api.checkProvider).not.toHaveBeenCalled()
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

const NO_KEY = { state: 'not_saved', version_id: null, saved_at: null, checked_at: null } as const

/**
 * No credential chosen for either provider: with no row for a method the server leaves its
 * subscription out and answers the key as not saved
 * (`intake-server/src/agents/credentials/credential-status.service.ts`, `project`).
 */
function noneInUse(settingsRevision = '7'): NonNullable<ProviderStatusDto['credentials']> {
  return {
    settings_revision: settingsRevision,
    claude: { api_key: NO_KEY },
    codex: { api_key: NO_KEY },
  }
}

/**
 * The versions in use on a VM profile: a Claude token and key, and nothing chosen for Codex. With
 * no row for a method the server answers `unknown` and no version
 * (`intake-server/src/agents/credentials/credential-status.service.ts`, `project`). A key the
 * guest couldn't check keeps both its times
 * (`intake-server/src/agents/shared-vm/credentials/api-key.ts`, `status`).
 */
function versionsInUse(
  key: 'saved' | 'refused' | 'unknown',
  settingsRevision = initial.revision,
): NonNullable<ProviderStatusDto['credentials']> {
  const none = { state: 'unknown', version_id: null, saved_at: null, checked_at: null } as const
  return {
    settings_revision: settingsRevision,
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

  test('Check again on a key the VM couldn’t check has that version checked, then reads the status', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('unknown') }))
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Claude', 'Key not checked'))

    const checked = deferred<ProviderCheckResultDto>()
    api.checkProvider.mockReturnValue(checked.promise)
    const readsBefore = statusReads(api)
    fireEvent.click(card.getByRole('button', { name: 'Check again' }))

    // The card shows the key, so the key's version is the one named.
    const check = { authentication: 'api_key', version_id: KEY_VERSION } as const
    await waitFor(() => expect(api.checkProvider).toHaveBeenCalledExactlyOnceWith('claude', check))
    expect(card.getByRole('button', { name: 'Check again' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    // One read at once, which still finds the key unchecked, and one after the check answers.
    await waitFor(() => expect(statusReads(api)).toBe(readsBefore + 1))
    expectCard('Claude', 'Key not checked')
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await act(async () => checked.resolve({ provider: 'claude', ...check, result: 'accepted' }))

    await waitFor(() => expectCard('Claude', 'Key saved'))
    expect(statusReads(api)).toBe(readsBefore + 2)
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

describe('a credential a dialog checks waits in the page’s draft', () => {
  /** Each check's answer, in order. Releases and a sign-in's own routes are always answered. */
  let checks: Response[]

  beforeEach(() => {
    checks = []
    send.mockImplementation(async (...request) => {
      const [call] = sentCalls({ mock: { calls: [request] } })
      const body = call?.body ?? {}
      if (call?.path === RELEASE) {
        return apiJson({ hold_id: body.hold_id, released: true })
      }
      if (call?.path === CODEX_HOLD_STATUS) {
        return codexHeld(9)
      }
      if (call?.path === CODEX_HOLDS) {
        return codexStarted(1)
      }
      const answer = checks.shift()
      if (!answer) {
        throw new Error('unexpected_check')
      }

      return answer
    })
  })

  afterEach(() => {
    // The dialogs reach the VM only through the intake API client, never a fetch of their own.
    expect(globalFetch).not.toHaveBeenCalled()
    for (const call of sentCalls(send)) {
      expect(call.path).toMatch(/^\/api\/v1\/agents\/credentials\/holds/)
    }
  })

  const API_KEY = `sk-ant-api03-${'a'.repeat(24)}`

  /** The credential row of one provider's card. */
  function credentialRow(provider: 'Claude' | 'Codex') {
    const card = within(screen.getByRole('group', { name: provider }))

    return within(card.getByRole('group', { name: `${provider} credential` }))
  }

  const saveBar = () => within(screen.getByRole('region', { name: 'Unsaved changes' }))

  /** The credential changes of the newest save. */
  function savedCredentials(api: Api) {
    return api.saveSettings.mock.calls.at(-1)?.[0].credentials
  }

  /** Checks a pasted key in the open dialog and takes its hold into the draft. */
  async function useKey(text: string) {
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Check key' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Use this key' }))
  }

  test('a checked key is marked unsaved on its card, and Save puts it in use and reads the VM afresh', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(row.getByText('New key · unsaved')).toBeVisible()
    expect(api.saveSettings).not.toHaveBeenCalled()
    expect(sentCalls(send).map(({ path }) => path)).toEqual([HOLDS])

    const readsBefore = api.providerStatus.mock.calls.length
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toEqual({ claude: { api_key: { hold_id: holdId(1) } } })
    // The save put the key in use, so the card asks the VM what is there now.
    await waitFor(() => expect(statusReads(api)).toBe(readsBefore + 1))
    await waitFor(() => expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument())
    // In use now: the page keeps no hold to release.
    expect(sentCalls(send).map(({ path }) => path)).toEqual([HOLDS])
  })

  test('Discard releases a checked key the page never saved', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    const row = credentialRow('Claude')
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)
    fireEvent.click(saveBar().getByRole('button', { name: 'Discard' }))

    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toEqual([
        [HOLDS, undefined],
        [RELEASE, holdId(1)],
      ]),
    )
    expect(screen.queryByText('New key · unsaved')).not.toBeInTheDocument()
    expect(api.saveSettings).not.toHaveBeenCalled()
  })

  test('with no key in use the button adds one, and a second check replaces the first one’s hold', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Codex' })).getByRole('button', { name: 'API key' }),
    )
    const row = credentialRow('Codex')

    const openAiKey = (letter: string) => `sk-proj-${letter.repeat(24)}`

    const openAi = { provider: 'codex', model_count: 9 } as const
    checks.push(held(1, openAi), held(2, openAi))
    fireEvent.click(await row.findByRole('button', { name: 'Add API key…' }))
    // Nothing is in use, so there is nothing to remove.
    expect(screen.queryByRole('button', { name: 'Remove key' })).not.toBeInTheDocument()
    await useKey(openAiKey('a'))
    fireEvent.click(row.getByRole('button', { name: 'Replace API key…' }))
    await useKey(openAiKey('b'))

    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toEqual([
        [HOLDS, undefined],
        [HOLDS, undefined],
        [RELEASE, holdId(1)],
      ]),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toEqual({ codex: { api_key: { hold_id: holdId(2) } } })
  })

  test('a save refused for its revision keeps the checked key until Reload, which releases it once', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    const row = credentialRow('Claude')
    checks.push(held(1))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)

    api.settings.mockResolvedValue({ ...bothOn, revision: '8' })
    api.saveSettings.mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))

    expect(
      await saveBar().findByText('These settings were changed in another tab or window'),
    ).toBeVisible()
    // The held key stays in the draft: nothing is released, and nothing is sent again.
    expect(row.getByText('New key · unsaved')).toBeVisible()
    expect(sentCalls(send).map(({ path }) => path)).toEqual([HOLDS])

    fireEvent.click(saveBar().getByRole('button', { name: 'Reload' }))
    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toEqual([
        [HOLDS, undefined],
        [RELEASE, holdId(1)],
      ]),
    )
    expect(screen.queryByText('New key · unsaved')).not.toBeInTheDocument()
    expect(api.saveSettings).toHaveBeenCalledTimes(1)
  })

  test('Remove in the token dialog is a draft change, which Save refuses while the provider is on', async () => {
    const api = await renderAgents()
    await waitFor(() => expectCard('Claude', 'Token saved'))
    const row = credentialRow('Claude')
    fireEvent.click(row.getByRole('button', { name: 'Subscription token…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(row.getByText('Removed on save')).toBeVisible()
    // The card would be left with no token, so it offers to add one.
    expect(row.getByRole('button', { name: 'Add subscription token…' })).toBeVisible()
    expectCard('Claude', 'Token saved')
    expect(send).not.toHaveBeenCalled()

    // Claude is on and would be left with no token. Sign out, below, saves for a provider that is off.
    await saved(() => expect(saveBar().getByText('Can’t save: 1 problem')).toBeVisible())
    expect(row.getByText('On, but no token')).toBeVisible()
    expect(api.saveSettings).not.toHaveBeenCalled()

    fireEvent.click(saveBar().getByRole('button', { name: 'Discard' }))
    expect(row.queryByText('Removed on save')).not.toBeInTheDocument()
    expect(row.getByRole('button', { name: 'Subscription token…' })).toBeVisible()
    expect(send).not.toHaveBeenCalled()
  })

  test('Sign out waits for Save, and Discard keeps the sign-in', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))

    expect(row.getByText('Signs out on save')).toBeVisible()
    expectCard('Codex', 'Signed in')
    expect(row.getByRole('button', { name: 'Sign in to ChatGPT…' })).toBeVisible()
    fireEvent.click(saveBar().getByRole('button', { name: 'Discard' }))
    expect(row.queryByText('Signs out on save')).not.toBeInTheDocument()

    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toEqual({ codex: { subscription: { remove: true } } })
    expect(send).not.toHaveBeenCalled()
  })

  test('Undo takes a drafted sign-out back, keeping the page’s other edits', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const row = credentialRow('Codex')
    expect(row.queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument()
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Codex' })).getByRole('switch', { name: 'On' }),
    )
    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))
    expect(saveBar().getByText('2 unsaved changes')).toBeVisible()
    fireEvent.click(row.getByRole('button', { name: 'Undo the sign-out' }))

    expect(row.queryByText('Signs out on save')).not.toBeInTheDocument()
    const signOut = row.getByRole('button', { name: 'Sign out' })
    expect(signOut).toHaveFocus()
    expect(row.queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument()
    expect(saveBar().getByText('1 unsaved change')).toBeVisible()
    expect(send).not.toHaveBeenCalled()
    expect(api.saveSettings).not.toHaveBeenCalled()
  })

  test('Undo drops a checked key from the draft and releases it once', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    const row = credentialRow('Claude')
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)
    fireEvent.click(row.getByRole('button', { name: 'Undo the new key' }))

    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toEqual([
        [HOLDS, undefined],
        [RELEASE, holdId(1)],
      ]),
    )
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()
    expect(row.getByRole('button', { name: 'Replace API key…' })).toBeVisible()
    // The sign-in method it switched to is still an unsaved change.
    expect(saveBar().getByText('1 unsaved change')).toBeVisible()
  })

  test('a ChatGPT sign-in is held by its dialog and takes effect with the page’s Save', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = await renderAgents()
    await waitFor(() => expectCard('Codex', 'Not signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const dialog = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    expect(dialog.queryByRole('textbox')).not.toBeInTheDocument()
    fireEvent.click(await dialog.findByRole('button', { name: 'Use this sign-in' }))

    expect(row.getByText('New sign-in · unsaved')).toBeVisible()
    expectCard('Codex', 'Not signed in')
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toEqual({ codex: { subscription: { hold_id: holdId(9) } } })
    // Handed to the page: the dialog neither cancelled the login nor released its sign-in.
    expect(sentCalls(send).map(({ path }) => path)).toEqual([CODEX_HOLDS, CODEX_HOLD_STATUS])
  })

  test('over a drafted ChatGPT sign-in, the dialog still offers to sign out, keeping the page’s other edits', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const first = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    // Nothing is drafted to sign in with yet: the card's own button signs out.
    expect(first.queryByRole('button', { name: 'Sign out instead' })).not.toBeInTheDocument()
    fireEvent.click(await first.findByRole('button', { name: 'Use this sign-in' }))
    expect(row.getByText('New sign-in · unsaved')).toBeVisible()

    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const again = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(again.getByRole('button', { name: 'Sign out instead' }))

    expect(row.getByText('Signs out on save')).toBeVisible()
    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toContainEqual([
        RELEASE,
        holdId(9),
      ]),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toEqual({ codex: { subscription: { remove: true } } })
    expect(api.saveSettings.mock.calls[0]?.[0].auto_tags_default).toBe(true)
  })

  test('an open sign-in dialog stops offering to sign out once what is in place is unknown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const first = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(await first.findByRole('button', { name: 'Use this sign-in' }))
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const dialog = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    expect(dialog.getByRole('button', { name: 'Sign out instead' })).toBeVisible()

    // Another tab saves: the status held is older than the settings, and its newer read is out.
    api.settings.mockResolvedValue({ ...initial, revision: '9' })
    api.providerStatus.mockReturnValue(deferred<ProviderStatusDto>().promise)
    // The harness's button sits behind the open dialog, where it has no accessible name.
    fireEvent.click(screen.getByText('Read settings again'))

    await waitFor(() =>
      expect(dialog.queryByRole('button', { name: 'Sign out instead' })).not.toBeInTheDocument(),
    )
    // Nor is it offered as dropping the draft: that would be a different change once known.
    expect(
      dialog.queryByRole('button', { name: 'Remove the unsaved sign-in' }),
    ).not.toBeInTheDocument()
  })

  test('after a saved sign-out, the button waits for the status read before it offers anything', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))
    const fresh = deferred<ProviderStatusDto>()
    api.providerStatus.mockReturnValue(fresh.promise)
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))

    // The read before the save still says signed in; the button neither says so nor acts on it.
    const button = await row.findByRole('button', { name: 'Sign-in…' })
    await waitFor(() =>
      expect(button).toHaveAccessibleDescription('The sign-in status isn’t known yet.'),
    )
    expect(row.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(row.queryByText('Signs out on save')).not.toBeInTheDocument()

    await act(async () =>
      fresh.resolve(providerStatus({ codex: codex('signed_out'), credentials: noneInUse('8') })),
    )
    const signIn = await row.findByRole('button', { name: 'Sign in to ChatGPT…' })
    await waitFor(() => expect(signIn).not.toHaveAttribute('aria-disabled', 'true'))
  })

  test('a sign-out a save of unknown outcome carries can’t be undone until the save settles', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    const row = credentialRow('Codex')
    fireEvent.click(await row.findByRole('button', { name: 'Sign out' }))
    expect(row.getByRole('button', { name: 'Undo the sign-out' })).toBeVisible()
    // The save may have applied: its answer is lost, and so is the read that would say.
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    api.settings.mockRejectedValueOnce(new TypeError('network_failed'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    await bar.findByRole('button', { name: 'Try again' })

    expect(row.getByText('Sign-out · save not confirmed')).toBeVisible()
    expect(row.queryByRole('button', { name: 'Undo the sign-out' })).not.toBeInTheDocument()
  })

  test('after a saved sign-in, a failed status read offers neither sign-in nor sign-out until one answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = await renderAgents()
    await waitFor(() => expectCard('Codex', 'Not signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const dialog = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(await dialog.findByRole('button', { name: 'Use this sign-in' }))
    api.providerStatus.mockRejectedValue(new IntakeRequestError(503, 'unavailable'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))

    const button = await row.findByRole('button', { name: 'Sign-in…' })
    await waitFor(() =>
      expect(button).toHaveAccessibleDescription(
        'The sign-in status couldn’t be read. Check again.',
      ),
    )
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(row.queryByRole('button', { name: 'Sign in to ChatGPT…' })).not.toBeInTheDocument()

    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_in'), credentials: noneInUse('8') }),
    )
    const card = within(screen.getByRole('group', { name: 'Codex' }))
    fireEvent.click(card.getByRole('button', { name: /Check again/ }))
    const signOut = await row.findByRole('button', { name: 'Sign out' })
    await waitFor(() => expect(signOut).not.toHaveAttribute('aria-disabled', 'true'))
  })

  test('a first sign-in only drafted can be removed from the draft, keeping the page’s other edits', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = await renderAgents()
    await waitFor(() => expectCard('Codex', 'Not signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const first = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(await first.findByRole('button', { name: 'Use this sign-in' }))
    expect(row.getByText('New sign-in · unsaved')).toBeVisible()

    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const again = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(again.getByRole('button', { name: 'Remove the unsaved sign-in' }))

    expect(row.queryByText('New sign-in · unsaved')).not.toBeInTheDocument()
    expect(row.queryByText('Signs out on save')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toContainEqual([
        RELEASE,
        holdId(9),
      ]),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toBeUndefined()
    expect(api.saveSettings.mock.calls[0]?.[0].auto_tags_default).toBe(true)
  })

  test('a status read that finds a ChatGPT sign-in leaves the open sign-in dialog alone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    // Codex's check is still running, so the status is read again.
    const laterRead = deferred<ProviderStatusDto>()
    api.providerStatus
      .mockResolvedValueOnce(providerStatus({ codex: codex('signed_out', { refreshing: true }) }))
      .mockReturnValue(laterRead.promise)
    await renderAgents(api)
    const row = credentialRow('Codex')
    const opener = await row.findByRole('button', { name: 'Sign in to ChatGPT…' })
    await waitFor(() => expect(opener).not.toHaveAttribute('aria-disabled', 'true'))
    opener.focus()
    fireEvent.click(opener)
    const dialog = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    await dialog.findByRole('button', { name: 'Use this sign-in' })

    laterRead.resolve(providerStatus({ codex: codex('signed_in') }))
    // Behind the dialog, the card's button becomes Sign out.
    const signOut = await row.findByRole('button', { name: 'Sign out', hidden: true })
    // The same button, so the dialog can give focus back to it.
    expect(signOut).toBe(opener)

    // Still the same dialog, with its sign-in neither cancelled nor released.
    fireEvent.click(dialog.getByRole('button', { name: 'Use this sign-in' }))
    expect(row.getByText('New sign-in · unsaved')).toBeVisible()
    expect(sentCalls(send).map(({ path }) => path)).toEqual([CODEX_HOLDS, CODEX_HOLD_STATUS])
  })

  test('on a profile with no agent VM the button says where the credential lives, with nothing to enter', async () => {
    const hostOnly = {
      state: 'unknown',
      reason: 'not_configured',
      last_sign_in_failure: null,
    } as const
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({ claude: hostOnly, codex: hostOnly, credentials: undefined }),
    )
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(await row.findByRole('button', { name: 'Sign-in…' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Claude subscription sign-in' }))

    expect(dialog.getByText('claude auth login')).toBeVisible()
    expect(dialog.queryByLabelText(/token|key/i)).not.toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Done' }))
    expect(screen.queryByText(/unsaved/)).not.toBeInTheDocument()
    expect(send).not.toHaveBeenCalled()
  })

  test('a worker that gave no status answer says nothing of the profile, so the button waits', async () => {
    const noAnswer = {
      state: 'unknown',
      reason: 'worker_unavailable',
      last_sign_in_failure: null,
    } as const
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({ claude: noAnswer, codex: noAnswer, credentials: undefined }),
    )
    await renderAgents(api)
    const row = credentialRow('Claude')
    await waitFor(() => expectCard('Claude', 'Session worker not answering'))
    const button = row.getByRole('button', { name: 'Sign-in…' })

    expect(button).toHaveAccessibleDescription('Waiting for the sign-in status.')
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  test('with the server’s credential records, a worker that gave no status answer is still an agent VM profile', async () => {
    const noAnswer = {
      state: 'unknown',
      reason: 'worker_unavailable',
      last_sign_in_failure: null,
    } as const
    const api = client()
    // The records come only from a profile with an agent VM.
    api.providerStatus.mockResolvedValue(
      providerStatus({ claude: noAnswer, codex: noAnswer, credentials: versionsInUse('saved') }),
    )
    await renderAgents(api)
    const row = credentialRow('Claude')
    await waitFor(() => expectCard('Claude', 'Session worker not answering'))
    const button = row.getByRole('button', { name: 'Subscription token…' })
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled', 'true'))
    fireEvent.click(button)

    expect(await screen.findByLabelText('Subscription token')).toBeVisible()
  })

  test('Undo of a key drafted over a save of unknown outcome goes back to the key that save carries', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1), held(2))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    api.settings.mockRejectedValueOnce(new TypeError('network_failed'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    await bar.findByRole('button', { name: 'Try again' })

    // A second key drafted over it can be taken back; the first, which Try again sends, can't.
    fireEvent.click(row.getByRole('button', { name: 'Replace API key…' }))
    await useKey(`${API_KEY}2`)
    fireEvent.click(row.getByRole('button', { name: 'Undo the new key' }))

    expect(row.getByText('New key · save not confirmed')).toBeVisible()
    expect(row.queryByRole('button', { name: 'Undo the new key' })).not.toBeInTheDocument()
    await waitFor(() =>
      expect(
        sentCalls(send)
          .filter(({ path }) => path === RELEASE)
          .map(({ body }) => body?.hold_id),
      ).toEqual([holdId(2)]),
    )
  })

  test('a key whose save is confirmed, though its read failed, is no longer marked unsaved on the card', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)
    expect(row.getByText('New key · unsaved')).toBeVisible()

    // The save applies and its answer is lost; Try again is answered from the receipt, and the
    // read of what it left is refused.
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    api.saveSettings.mockImplementationOnce(
      async ({ save_id }) => ({ save_id, revision: '8', replayed: true }) as never,
    )
    api.settings.mockRejectedValueOnce(new TypeError('network_failed'))
    api.providerStatus.mockResolvedValue(
      providerStatus({ credentials: versionsInUse('saved', '8') }),
    )
    const readsBefore = statusReads(api)
    fireEvent.click(await bar.findByRole('button', { name: 'Try again' }))

    expect(await bar.findByText('Saved.')).toBeVisible()
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()
    // The status is read afresh at once, but shown only beside settings as new: after Reload.
    await waitFor(() => expect(statusReads(api)).toBeGreaterThan(readsBefore))
    expectCard('Claude', 'Checking…')
    api.settings.mockResolvedValue(withKeyMethod('8'))
    fireEvent.click(bar.getByRole('button', { name: 'Reload' }))
    await waitFor(() => expectCard('Claude', 'Key saved'))
  })

  test('a key whose save got no answer, once the settings and status show it saved, is not called unsaved', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)

    // The save applies and its answer is lost; the reads that follow show what it left.
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    api.settings.mockResolvedValue(withKeyMethod('8'))
    api.providerStatus.mockResolvedValue(
      providerStatus({ credentials: versionsInUse('saved', '8') }),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    await bar.findByRole('button', { name: 'Try again' })
    // As this tab's own live notice does: the settings are read again, and then the status.
    fireEvent.click(screen.getByText('Read settings again'))

    await waitFor(() => expectCard('Claude', 'Key saved'))
    expect(row.getByText('New key · save not confirmed')).toBeVisible()
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()
    // The help says the same, and no longer promises the previous key until Save.
    fireEvent.click(row.getByRole('button', { name: 'About Claude’s sign-in' }))
    expect(await screen.findByText(/It may already be\s+in use\./)).toBeVisible()
    expect(screen.queryByText(/Until then sessions keep using/)).not.toBeInTheDocument()

    // Try again, its answer held open: the earlier missing answer still stands.
    const retry = deferred<AgentSettingsDto>()
    api.saveSettings.mockReturnValueOnce(retry.promise)
    fireEvent.click(bar.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledTimes(2))
    expect(row.getByText('New key · save not confirmed')).toBeVisible()
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()

    // The receipt confirms the save; the read of the settings it left is still out.
    api.settings.mockReturnValueOnce(deferred<AgentSettingsDto>().promise)
    const { save_id } = api.saveSettings.mock.calls[1][0]
    await act(async () => retry.resolve({ save_id, revision: '8', replayed: true } as never))
    await waitFor(() =>
      expect(row.queryByText('New key · save not confirmed')).not.toBeInTheDocument(),
    )
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()
  })

  test('a replayed save shows nothing of the key until its settings are read: pill and note agree', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    api.saveSettings.mockImplementationOnce(
      async ({ save_id }) => ({ save_id, revision: '8', replayed: true }) as never,
    )
    // The receipt's status read lands before the read of the settings the save left.
    const settingsRead = deferred<AgentSettingsDto>()
    api.settings.mockReturnValueOnce(settingsRead.promise)
    api.providerStatus.mockResolvedValue(
      providerStatus({ credentials: versionsInUse('saved', '8') }),
    )
    const readsBefore = statusReads(api)
    fireEvent.click(await bar.findByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(statusReads(api)).toBeGreaterThan(readsBefore))
    await act(async () => {})

    // As while the save is in flight: no "Key saved" beside a key still marked unsaved.
    expectCard('Claude', 'Checking…')

    await act(async () => settingsRead.resolve(withKeyMethod('8')))
    await waitFor(() => expectCard('Claude', 'Key saved'))
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()
  })

  /** The settings a save of the Claude key method leaves, at `revision`. */
  function withKeyMethod(revision: string): AgentSettingsDto {
    const claude = { ...initial.providers.claude, authentication: 'api_key' as const }

    return { ...initial, providers: { ...initial.providers, claude }, revision }
  }

  /** Opens the dialog that replaces the Claude key in use, with one check staged. */
  async function openKeyDialog(
    api: Api,
    dirty?: (value: boolean) => void,
    key: 'saved' | 'refused' = 'saved',
  ) {
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse(key) }))
    await renderAgents(api, dirty)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    fireEvent.click(
      await credentialRow('Claude').findByRole('button', { name: 'Replace API key…' }),
    )
  }

  test('a sign-out save that answers after leaving and returning stops the card offering Sign out at once', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    fireEvent.click(await credentialRow('Codex').findByRole('button', { name: 'Sign out' }))

    let finish = () => {}

    api.saveSettings.mockImplementationOnce(
      ({ expected_revision: _, ...fields }) =>
        new Promise<AgentSettingsDto>((resolve) => {
          finish = () => resolve({ ...fields, revision: '8' } as AgentSettingsDto)
        }),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Leave Agents' }))
    fireEvent.click(screen.getByRole('button', { name: 'Return to Agents' }))
    // Open again on the settings and status from before the save: still signed in.
    await waitFor(() =>
      expect(credentialRow('Codex').getByRole('button', { name: 'Sign out' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    )

    // The save answers; the reads it starts are still out.
    const next = deferred<ProviderStatusDto>()
    api.providerStatus.mockReturnValue(next.promise)
    api.settings.mockReturnValue(deferred<AgentSettingsDto>().promise)
    await act(async () => finish())

    const row = credentialRow('Codex')
    expect(row.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()
    expect(row.getByRole('button', { name: 'Sign-in…' })).toHaveAttribute('aria-disabled', 'true')
    expectCard('Codex', 'Checking…')
  })

  test('a save refused for its revision stops the card acting on the status it held', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    const row = credentialRow('Codex')
    await row.findByRole('button', { name: 'Sign out' })
    fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
    // Another tab saved first; this tab's read of those settings and its status read are out.
    api.saveSettings.mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
    api.settings.mockReturnValue(deferred<AgentSettingsDto>().promise)
    api.providerStatus.mockReturnValue(deferred<ProviderStatusDto>().promise)
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))

    await waitFor(() =>
      expect(row.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument(),
    )
    expectCard('Codex', 'Checking…')
  })

  test('a save that succeeds after the operator left and came back reads the status again', async () => {
    const api = client()
    await openKeyDialog(api, undefined, 'refused')
    await useKey(API_KEY)

    let finish: () => AgentSettingsDto = () => initial

    api.saveSettings.mockImplementationOnce(
      ({ expected_revision: _, ...fields }) =>
        new Promise<AgentSettingsDto>((resolve) => {
          finish = () => {
            const settings = { ...fields, revision: '8' } as AgentSettingsDto
            resolve(settings)

            return settings
          }
        }),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Leave Agents' }))
    // The return visit's own settings read is still out when the save answers.
    api.settings.mockReturnValueOnce(deferred<AgentSettingsDto>().promise)
    fireEvent.click(screen.getByRole('button', { name: 'Return to Agents' }))
    await screen.findByRole('group', { name: 'Claude' })

    api.providerStatus.mockResolvedValue(
      providerStatus({ credentials: versionsInUse('saved', '8') }),
    )
    await act(async () => {
      api.settings.mockResolvedValue(finish())
    })

    await waitFor(() => expectCard('Claude', 'Key saved'))
    // The page is open for edits on a read it saw start, not left showing cached settings.
    await waitFor(() =>
      expect(
        screen
          .getByRole('textbox', { name: 'Instructions for every new batch' })
          .closest('[inert]'),
      ).toBeNull(),
    )
  })

  test('the leave prompt names a checked key no save carries, and not one a sent save carries', async () => {
    const dirty = vi.fn()
    const api = client()
    await openKeyDialog(api, dirty)
    await useKey(API_KEY)

    const ask = () => void act(() => void dirty.mock.lastCall?.[1]?.())

    ask()
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'Claude’s checked new key will be thrown away too.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))

    // The save applies and its answer is lost; a later edit is all that leaving drops.
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    await within(screen.getByRole('region', { name: 'Unsaved changes' })).findByRole('button', {
      name: 'Try again',
    })
    fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
    ask()
    const prompt = await screen.findByRole('dialog')
    expect(prompt).toHaveTextContent('1 change made since hasn’t been sent')
    expect(prompt).not.toHaveTextContent('thrown away')
  })

  test('a save refused after the operator left releases the key it named', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    fireEvent.click(
      await credentialRow('Claude').findByRole('button', { name: 'Replace API key…' }),
    )
    await useKey(API_KEY)

    let refuse: (error: Error) => void = () => undefined

    api.saveSettings.mockImplementationOnce(
      () => new Promise<never>((_, reject) => (refuse = reject)),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Leave Agents' }))
    send.mockClear()
    refuse(new IntakeRequestError(412, 'revision_conflict'))

    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toEqual([
        [RELEASE, holdId(1)],
      ]),
    )
  })

  test('after a save that replaces a refused key, the card says Checking, not the old refusal', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    const row = credentialRow('Claude')
    await waitFor(() => expectCard('Claude', 'Key rejected'))
    checks.push(held(1))
    fireEvent.click(row.getByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)

    // The read that follows the save is still out.
    const afterSave = deferred<ProviderStatusDto>()
    api.providerStatus.mockReturnValue(afterSave.promise)
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument())

    expectCard('Claude', 'Checking…')
    expect(row.queryByText(/^Refused ·/)).not.toBeInTheDocument()
    await act(async () =>
      afterSave.resolve(providerStatus({ credentials: versionsInUse('saved', '8') })),
    )
    await waitFor(() => expectCard('Claude', 'Key saved'))
  })

  test('the credential button waits for the status to say what kind of profile this is', async () => {
    const api = client()
    const firstRead = deferred<ProviderStatusDto>()
    api.providerStatus.mockReturnValue(firstRead.promise)
    await renderAgents(api)
    const row = credentialRow('Claude')
    const button = row.getByRole('button', { name: 'Sign-in…' })

    expect(button).toHaveAccessibleDescription('Waiting for the sign-in status.')
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const hostOnly = {
      state: 'unknown',
      reason: 'not_configured',
      last_sign_in_failure: null,
    } as const
    await act(async () =>
      firstRead.resolve(
        providerStatus({ claude: hostOnly, codex: hostOnly, credentials: undefined }),
      ),
    )
    // Only now is there a dialog to open, and it is the host's.
    fireEvent.click(await row.findByRole('button', { name: 'Sign-in…' }))
    expect(screen.getByRole('dialog', { name: 'Claude subscription sign-in' })).toBeVisible()
    expect(send).not.toHaveBeenCalled()
  })

  test('a save that changes both providers’ credentials reads their status afresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    fireEvent.click(
      await credentialRow('Claude').findByRole('button', { name: 'Replace API key…' }),
    )
    await useKey(API_KEY)
    fireEvent.click(credentialRow('Codex').getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const signIn = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(await signIn.findByRole('button', { name: 'Use this sign-in' }))

    const readsBefore = api.providerStatus.mock.calls.length
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(Object.keys(savedCredentials(api) ?? {})).toEqual(['claude', 'codex'])
    // The hook's own test shows one read answers for both providers.
    await waitFor(() => expect(statusReads(api)).toBeGreaterThan(readsBefore))
  })
})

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

describe('the provider cards as the design draws them', () => {
  /** The top strip of a card: its name, pill and switch. */
  function strip(provider: string) {
    const name = within(screen.getByRole('group', { name: provider })).getByText(provider, {
      selector: 'b',
    })

    return { name, strip: name.parentElement?.parentElement as HTMLElement }
  }

  test('a light border parts the top strip from the body, and a provider that is off has a darker strip and a muted name', async () => {
    await renderAgents()
    const on = strip('Claude')
    expect(on.strip).toHaveStyle({
      'border-bottom-style': 'solid',
      'border-bottom-width': '1px',
      'border-bottom-color': 'var(--line)',
    })
    expect(on.strip).not.toHaveStyle({ 'background-color': 'var(--surface-2)' })
    expect(on.name).not.toHaveStyle({ color: 'var(--muted)' })

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('switch', { name: 'On' }),
    )
    const off = strip('Claude')
    expect(off.strip).toHaveStyle({ 'background-color': 'var(--surface-2)' })
    expect(off.name).toHaveStyle({ color: 'var(--muted)' })
  })

  test('a field’s label is grey and uppercase, above its control', async () => {
    await renderAgents()
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    for (const text of ['Sign-in', 'Default model and effort']) {
      const label = card.getByText(text)
      expect(label).toHaveStyle({ 'text-transform': 'uppercase', color: 'var(--muted)' })
    }
    const label = card.getByText('Sign-in')
    const control = card.getByRole('group', { name: 'Claude sign-in' })
    expect(label.compareDocumentPosition(control)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    // Stacked: the label's row and the control share a column, not a line.
    expect(label.parentElement?.parentElement).toHaveStyle({ 'flex-direction': 'column' })
    expect(label.parentElement?.parentElement).toContainElement(control)
  })

  test('each explanation sits behind an info button: the sign-in’s beside the credential button', async () => {
    await renderAgents()
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    const row = within(card.getByRole('group', { name: 'Claude credential' }))
    const help = row.getByRole('button', { name: 'About Claude’s sign-in' })
    // The design's "i" in a circle, not a question mark.
    expect(help.querySelector('circle')).not.toBeNull()
    expect(
      within(screen.getByRole('group', { name: 'Claude' }))
        .getByRole('button', { name: 'About Claude’s model list' })
        .querySelector('circle'),
    ).not.toBeNull()
  })

  test('Default provider is a plain row under the cards, not a card of its own', async () => {
    await renderAgents()
    const control = screen.getByRole('group', { name: 'Default provider' })
    expect(screen.getByRole('button', { name: 'About the default provider' })).toBeVisible()
    expect(control.closest('section')).toBe(
      screen.getByRole('group', { name: 'Claude' }).closest('section'),
    )
    expect(screen.queryByRole('region', { name: 'Default provider' })).not.toBeInTheDocument()
    // No separator line above it.
    const row = control.parentElement?.parentElement as HTMLElement
    expect(getComputedStyle(row).borderTopStyle).not.toBe('solid')
  })
})

test('a provider card’s switch, sign-in and default model save with the steps, in one request', async () => {
  const api = await renderAgents()
  const codex = screen.getByRole('group', { name: 'Codex' })
  fireEvent.click(within(codex).getByRole('switch', { name: 'On' }))
  fireEvent.click(within(codex).getByRole('button', { name: 'API key' }))
  // The key is checked in the card's dialog, so the help names no host environment variable.
  expect(signInHelp('Codex').queryByText('OPENAI_API_KEY')).not.toBeInTheDocument()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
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

const MESSAGE = 'These settings were changed in another tab or window'

/** A page with one unsaved edit, told of settings another tab saved with Claude off. */
async function draftUnderNewerSettings() {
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
  await renderAgents(api)
  pick(
    within(screen.getByRole('group', { name: 'Codex' })).getByRole('combobox', {
      name: 'Default model',
    }),
    'GPT-6-Luna gpt-6-luna',
  )
  fireEvent.click(screen.getByRole('button', { name: 'Read settings again' }))
  await waitFor(() => expect(api.settings).toHaveBeenCalledTimes(2))
  expect(await screen.findByText(MESSAGE)).toBeVisible()

  return api
}

function pageBar() {
  return within(screen.getByRole('region', { name: 'Unsaved changes' }))
}

function claudeSwitch() {
  return within(screen.getByRole('group', { name: 'Claude' })).getByRole('switch', { name: 'On' })
}

test('a newer read under unsaved changes asks for a reload, and nothing is saved over it', async () => {
  const api = await draftUnderNewerSettings()
  const codex = within(screen.getByRole('group', { name: 'Codex' }))
  // The draft stays on screen as it was.
  expect(claudeSwitch()).toBeChecked()
  expect(codex.getByText('GPT-6-Luna')).toBeVisible()
  const save = pageBar().getByRole('button', { name: 'Save changes' })
  expect(save).toHaveAccessibleDescription(`${MESSAGE}.`)
  fireEvent.click(save)
  expect(api.saveSettings).not.toHaveBeenCalled()

  fireEvent.click(pageBar().getByRole('button', { name: 'Reload' }))
  await waitFor(() => expect(claudeSwitch()).not.toBeChecked())
  expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument()
  expect(codex.queryByText('GPT-6-Luna')).not.toBeInTheDocument()
  expect(api.saveSettings).not.toHaveBeenCalled()
})

test('leaving and returning while the message shows opens the form on the newer settings', async () => {
  await draftUnderNewerSettings()
  fireEvent.click(screen.getByRole('button', { name: 'Leave Agents' }))
  fireEvent.click(screen.getByRole('button', { name: 'Return to Agents' }))

  await waitFor(() => expect(claudeSwitch()).not.toBeChecked())
  expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument()
})

test('settings saved elsewhere have the cards wait for a status read made after them', async () => {
  const api = client()
  api.settings.mockResolvedValueOnce(initial).mockResolvedValue({ ...initial, revision: '9' })
  api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
  await renderAgents(api)
  const row = within(screen.getByRole('group', { name: 'Codex' }))
  await row.findByRole('button', { name: 'Sign out' })
  const next = deferred<ProviderStatusDto>()
  api.providerStatus.mockReturnValue(next.promise)
  const before = api.providerStatus.mock.calls.length

  fireEvent.click(screen.getByRole('button', { name: 'Read settings again' }))

  // The other save may have signed Codex out: the status from before it offers nothing.
  const button = await row.findByRole('button', { name: 'Sign-in…' })
  await waitFor(() =>
    expect(button).toHaveAccessibleDescription('The sign-in status isn’t known yet.'),
  )
  // One read is asked for the newer settings, with no new provider check.
  expect(api.providerStatus.mock.calls.slice(before)).toEqual([[{ credentials: true }]])
  await act(async () =>
    next.resolve(providerStatus({ codex: codex('signed_out'), credentials: noneInUse('9') })),
  )
  const signIn = await row.findByRole('button', { name: 'Sign in to ChatGPT…' })
  await waitFor(() => expect(signIn).not.toHaveAttribute('aria-disabled', 'true'))
  expect(api.providerStatus.mock.calls.slice(before)).toHaveLength(1)
})

test('a page that opens on settings newer than the status it holds waits for a newer status', async () => {
  const api = client()
  api.settings.mockResolvedValue({ ...initial, revision: '9' })
  const next = deferred<ProviderStatusDto>()
  // The first status was read before the other tab's save, which signed Codex out.
  api.providerStatus
    .mockResolvedValueOnce(providerStatus({ codex: codex('signed_in') }))
    .mockReturnValue(next.promise)
  await renderAgents(api)
  const row = within(screen.getByRole('group', { name: 'Codex' }))

  const button = await row.findByRole('button', { name: 'Sign-in…' })
  await waitFor(() => expect(api.providerStatus).toHaveBeenCalledTimes(2))
  expect(button).toHaveAccessibleDescription('The sign-in status isn’t known yet.')
  expect(row.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()

  await act(async () =>
    next.resolve(providerStatus({ codex: codex('signed_out'), credentials: noneInUse('9') })),
  )
  const signIn = await row.findByRole('button', { name: 'Sign in to ChatGPT…' })
  await waitFor(() => expect(signIn).not.toHaveAttribute('aria-disabled', 'true'))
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
