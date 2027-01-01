import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { sessionList, sessionRow } from '#/test/agent-sessions'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, vi, type Mock } from 'vitest'
import type {
  AgentProviderId,
  AgentSessionListDto,
  AgentSettingsDto,
  AgentSettingsUpdateDto,
  ProviderCheckDto,
  ProviderCheckResultDto,
  ProviderStatusDto,
} from '@invimport/contracts'
import { type agentsClient } from '@invimport/contracts/client'
import { useQueryClient } from '@tanstack/react-query'
import { fixtureScope, render } from '#/test/render'
import { serverQueryKey } from '#/queries/scope'
import { AgentsSection } from '#/components/settings/AgentsSection'
import { credentialClient } from '#/test/credential-api'
import { agentSettings } from '#/test/agent-settings'
import { builtinModelCatalog } from '#/test/model-catalog'
import { readiness } from '#/test/agents-readiness'

export { readiness }

export const initialSelection = {
  provider: 'claude',
  authentication: 'subscription',
  model: 'sonnet',
} as const
export const initial: AgentSettingsDto = agentSettings('7', {
  provider: 'claude',
  authentication: 'subscription',
  model: 'sonnet',
})

export function client() {
  // The credential dialogs go through a real agents client, which checks each reply against the contract.
  const credentials = credentialClient((...request) => send(...request))
  // A read after a save answers with what it saved, as the server's does.
  let held = initial
  const api = {
    settings: vi.fn(async () => held),
    saveSettings: vi.fn(
      async ({
        expected_revision: _,
        ...fields
      }: AgentSettingsUpdateDto): Promise<AgentSettingsDto> => {
        held = { ...fields, revision: '8' }
        return held
      },
    ),
    // The meter reads the server's totals, which count sessions on no page this list holds.
    sessions: vi.fn(async (): Promise<AgentSessionListDto> =>
      sessionList({
        sessions: [sessionRow({ state: 'running', session_state: 'running', occupies_lane: true })],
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

export const TOKEN_VERSION = '81000000000040008000000000000001'
export const KEY_VERSION = '82000000000040008000000000000002'

export const NO_KEY = {
  state: 'not_saved',
  version_id: null,
  saved_at: null,
  checked_at: null,
} as const

/**
 * No credential chosen for either provider: with no row for a method the server leaves its
 * subscription out and answers the key as not saved
 * (`intake-server/src/agents/credentials/credential-status.service.ts`, `project`).
 */
export function noneInUse(settingsRevision = '7'): NonNullable<ProviderStatusDto['credentials']> {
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
export function versionsInUse(
  key: 'saved' | 'refused' | 'unknown',
  settingsRevision = initial.revision,
  versionId = KEY_VERSION,
  checkedAt = CHECKED_AT,
): NonNullable<ProviderStatusDto['credentials']> {
  const none = { state: 'unknown', version_id: null, saved_at: null, checked_at: null } as const
  return {
    settings_revision: settingsRevision,
    claude: {
      subscription: TOKEN_VERSION,
      api_key: {
        state: key,
        version_id: versionId,
        saved_at: checkedAt,
        checked_at: checkedAt,
      },
    },
    codex: { api_key: none },
  }
}

/** The read-only status: a saved Claude token and Codex signed out, unless a test says otherwise. */
/**
 * A VM profile's status. The server always sends such a profile its credential records, stamped
 * with the settings revision (`intake-server/src/agents/providers/provider-status.service.ts`,
 * `readProviderStatus`); a host profile's status passes `credentials: undefined`.
 */
export function providerStatus(overrides: Partial<ProviderStatusDto> = {}): ProviderStatusDto {
  return {
    credentials: noneInUse(),
    claude: { state: 'saved', saved_at: null, checked_at: CHECKED_AT, last_sign_in_failure: null },
    codex: codex('signed_out'),
    read_at: '2026-11-24T05:00:00.000Z',
    ...overrides,
  }
}

export const CHECKED_AT = '2026-11-24T05:00:00.000Z'

/** A known Codex state, checked at `checkedAt`, with a newer check running when `refreshing`. */
export function codex(
  state: 'signed_in' | 'signed_out',
  { checkedAt = CHECKED_AT, refreshing = false } = {},
): ProviderStatusDto['codex'] {
  return { state, checked_at: checkedAt, refreshing, last_sign_in_failure: null }
}

/** How many times the status has been read. */
export function statusReads(api: Api) {
  return api.providerStatus.mock.calls.length
}

export type Api = ReturnType<typeof client>

/** Agents page held in state, so Leave and Return unmount and remount it as the route would. */
export function Harness({ api, dirty }: { api: Api; dirty?: (value: boolean) => void }) {
  const [mounted, setMounted] = useState(true)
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
      <button onClick={() => setMounted(false)}>Leave Agents</button>
      <button onClick={() => setMounted(true)}>Return to Agents</button>
      {mounted ? (
        <AgentsSection
          client={api as unknown as ReturnType<typeof agentsClient>}
          onDirtyChange={dirty ?? vi.fn()}
        />
      ) : null}
    </>
  )
}

/** Settings already cached from an earlier visit. */
export function Primed({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  useState(() => queryClient.setQueryData(serverQueryKey(fixtureScope, 'agent-settings'), initial))
  return children
}

export async function renderAgents(
  api = client(),
  dirty?: (value: boolean) => void,
  ready = 'Claude',
) {
  render(<Harness api={api} dirty={dirty} />)
  if (ready === 'Claude') {
    await screen.findByRole('group', { name: 'Claude' })
  } else {
    await screen.findByRole('textbox', { name: ready })
  }
  return api
}

/** A provider card's status pill describes the card. */
export function expectCard(provider: 'Claude' | 'Codex', status: string) {
  expect(screen.getByRole('group', { name: provider })).toHaveAccessibleDescription(status)
}

/** Opens a card's sign-in help, leaving any other open one closed, and answers its panel. */
export function signInHelp(provider: 'Claude' | 'Codex') {
  const label = `About ${provider}’s sign-in`
  fireEvent.click(screen.getByRole('button', { name: label }))
  return within(screen.getByRole('dialog', { name: label }))
}

export const unreachable: ProviderStatusDto['codex'] = {
  state: 'unknown',
  reason: 'vm_unreachable',
  last_sign_in_failure: null,
}

/** The intake API's credential routes, as the sign-in dialogs' client reaches them. */
export let send: Mock<typeof fetch>
/** Any request sent around the client; nothing on this page sends one. */
export let globalFetch: Mock<typeof fetch>

export function installAgentsSectionTest() {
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
}

/** A subsection's card, inside its region of the same name, to scope its own Save. */
export const card = (name: string) => screen.getAllByRole('region', { name }).at(-1)!

/** Picks an option in a model picker, by searching for it first. */
export function pick(picker: HTMLElement, option: string, search = option.split(' ').at(-1)!) {
  fireEvent.change(picker, { target: { value: search } })
  fireEvent.click(screen.getByRole('option', { name: option }))
}

/** Presses the page's Save, then waits for what it sent. */
export async function saved(assertion: () => void) {
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Unsaved changes' })).getByRole('button', {
      name: 'Save changes',
    }),
  )
  await waitFor(assertion)
}

export const bothOn = agentSettings(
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

export const MESSAGE = 'These settings were changed in another tab or window'

/** A page with one unsaved edit, told of settings another tab saved with Claude off. */
export async function draftUnderNewerSettings() {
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

export function pageBar() {
  return within(screen.getByRole('region', { name: 'Unsaved changes' }))
}

export function claudeSwitch() {
  return within(screen.getByRole('group', { name: 'Claude' })).getByRole('switch', { name: 'On' })
}
