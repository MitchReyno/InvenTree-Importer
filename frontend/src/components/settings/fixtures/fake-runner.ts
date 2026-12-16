import type {
  AgentCredentialMethod,
  AgentProviderId,
  AgentSettingsUpdateDto,
  CodexHoldCommandDto,
  CodexHoldPollDto,
  CredentialCheckDto,
  CredentialHoldDto,
  CredentialReleaseDto,
} from '@invimport/contracts'
import { checkAgentSettingsPage, type CredentialFacts } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'

type InUse = { version: string; at: string } | null

/**
 * The fixture's stand-in for the agent VM: the read-only provider status, the credential checks
 * the dialogs send through the intake API, and what a page save puts in use. Staged for the demo:
 * a pasted credential is held unless its text contains `refused`, and a ChatGPT sign-in is held
 * on the third status read after its start.
 */
export const fakeVm = {
  inUse: {
    claude: {
      subscription: { version: versionId(1), at: '2026-11-24T02:10:00.000Z' } as InUse,
      api_key: null as InUse,
    },
    codex: { subscription: null as InUse, api_key: null as InUse },
  },
  /** Checked credentials no save has put in use. */
  holds: new Map<string, CredentialHoldDto>(),
  made: 1,
  /** The pending ChatGPT login and how often its status was read. */
  login: null as { id: string; polls: number } | null,
  /** When the VM last checked Codex, and when a check it is running finishes. */
  codexCheckedAt: Date.now() - 4 * 60_000,
  codexCheckEndsAt: 0,
  /** A sign-in change forgot the last check, and none has finished since. */
  codexForgotten: false,
}

function versionId(index: number) {
  return index.toString(16).padStart(32, '0')
}

/** How long the fake VM's Codex check takes, like `account/read` on the real one. */
const CODEX_CHECK_MS = 1500

/** Check again: the fake VM starts a Codex check unless one is running. */
export function fakeCodexCheck() {
  if (Date.now() >= fakeVm.codexCheckEndsAt) {
    fakeVm.codexCheckEndsAt = Date.now() + CODEX_CHECK_MS
  }
}

function keyStatus(key: InUse, checkedAt: string) {
  if (!key) {
    return { state: 'unknown' as const, version_id: null, saved_at: null, checked_at: null }
  }

  return { state: 'saved' as const, version_id: key.version, saved_at: key.at, checked_at: checkedAt }
}

function codexStatus(now: number) {
  if (fakeVm.codexForgotten && fakeVm.inUse.codex.subscription) {
    return { state: 'unknown' as const, reason: 'checking' as const, last_sign_in_failure: null }
  }

  return {
    state: fakeVm.inUse.codex.subscription ? ('signed_in' as const) : ('signed_out' as const),
    checked_at: new Date(fakeVm.codexCheckedAt).toISOString(),
    refreshing: fakeVm.codexCheckEndsAt > now,
    last_sign_in_failure: null,
  }
}

/** The read-only status the intake API reports, from the fake VM's state. */
export function fakeProviderStatus() {
  const now = Date.now()
  if (fakeVm.codexCheckEndsAt && now >= fakeVm.codexCheckEndsAt) {
    fakeVm.codexCheckedAt = fakeVm.codexCheckEndsAt
    fakeVm.codexCheckEndsAt = 0
    fakeVm.codexForgotten = false
  }
  const checkedAt = new Date(now).toISOString()
  const { claude, codex } = fakeVm.inUse

  return {
    credentials: {
      claude: {
        subscription: claude.subscription?.version ?? null,
        api_key: keyStatus(claude.api_key, checkedAt),
      },
      codex: {
        subscription: codex.subscription?.version ?? null,
        api_key: keyStatus(codex.api_key, checkedAt),
      },
    },
    claude: claude.subscription
      ? {
          state: 'saved' as const,
          saved_at: claude.subscription.at,
          checked_at: checkedAt,
          last_sign_in_failure: {
            attempt_id: '70000000-0000-4000-8000-000000000007',
            failure_id: '71000000-0000-4000-8000-000000000007',
            failed_at: '2026-11-23T21:40:00.000Z',
          },
        }
      : { state: 'not_saved' as const, checked_at: checkedAt, last_sign_in_failure: null },
    codex: codexStatus(now),
    read_at: checkedAt,
  }
}

const DEVICE_URL = 'https://auth.openai.com/codex/device'

/** How long the fake VM takes over a credential command, and over a check with the provider. */
const COMMAND_MS = 500
const CHECK_MS = 1400

/** How long a checked credential waits for a save, as the intake server keeps it. */
const HOLD_MS = 60 * 60_000

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function hold(
  provider: AgentProviderId,
  authentication: AgentCredentialMethod,
  modelCount: number | null,
): CredentialHoldDto {
  fakeVm.made += 1
  const now = Date.now()
  const made: CredentialHoldDto = {
    hold_id: versionId(fakeVm.made),
    provider,
    authentication,
    checked_at: new Date(now).toISOString(),
    expires_at: new Date(now + HOLD_MS).toISOString(),
    // Every check today asks the provider (`checked: 'provider'` in the same file).
    checked: 'provider',
    model_count: modelCount,
  }
  fakeVm.holds.set(made.hold_id, made)

  return made
}

/** The dialogs' credential checks, as the in-memory agents client answers them. */
export const fakeCredentialCommands = {
  checkCredential: async (input: CredentialCheckDto) => {
    const text = 'token' in input ? input.token : input.key
    await delay(CHECK_MS)
    // The VM asks the provider's models endpoint for every pasted credential, and one it refuses
    // is never held (`check` in intake-server/src/agents/shared-vm/credentials/api-key.ts).
    if (text.includes('refused')) {
      throw new IntakeRequestError(422, 'credential_refused')
    }

    return hold(input.provider, input.authentication, input.provider === 'claude' ? 14 : 9)
  },
  releaseCredential: async (input: CredentialReleaseDto) => {
    await delay(COMMAND_MS)
    if (!fakeVm.holds.delete(input.hold_id)) {
      throw new IntakeRequestError(409, 'credential_hold_unavailable')
    }

    return { hold_id: input.hold_id, released: true as const }
  },
  codexHoldCommand: async (input: CodexHoldCommandDto) => {
    await delay(COMMAND_MS)
    // The guest takes one login at a time and acts only on the login a command names
    // (`performPending` in intake-server/src/agents/shared-vm/credentials/codex-login.ts).
    const named = input.action === 'cancel' ? input.login_id : null
    if (fakeVm.login !== null && fakeVm.login.id !== named) {
      throw new IntakeRequestError(503, 'credential_unavailable')
    }
    if (input.action === 'cancel') {
      // A cancel that finds no login has what it asked for (`codexAcknowledgement`).
      fakeVm.login = null

      return { state: 'disconnected' as const, login_id: input.login_id }
    }
    fakeVm.made += 1
    fakeVm.login = { id: `6d1f2a40-0000-4000-8000-${String(fakeVm.made).padStart(12, '0')}`, polls: 0 }

    return { state: 'pending' as const, login_id: fakeVm.login.id, verification_url: DEVICE_URL }
  },
  codexHoldStatus: async (input: CodexHoldPollDto) => {
    await delay(COMMAND_MS)
    const login = fakeVm.login
    if (login === null) {
      // No login is pending, which the poll route answers as disconnected (`perform`).
      return { state: 'disconnected' as const }
    }
    if (login.id !== input.login_id) {
      throw new IntakeRequestError(503, 'credential_unavailable')
    }
    login.polls += 1
    // Staged: nobody approves the code in ChatGPT here, so the fixture approves it by the third poll.
    if (login.polls < 3) {
      return {
        state: 'pending' as const,
        login_id: login.id,
        verification_url: DEVICE_URL,
        user_code: 'BENCH-4821',
      }
    }
    fakeVm.login = null

    return { state: 'held' as const, hold: hold('codex', 'subscription', null) }
  },
}

const PROVIDERS = ['claude', 'codex'] as const
const METHODS = ['subscription', 'api_key'] as const

/** What the fake VM has in use and holds, as the page check asks (`pageFacts` in agent-page.service.ts). */
const vmFacts: CredentialFacts = {
  presence: (provider, method) => (fakeVm.inUse[provider][method] ? 'present' : 'missing'),
  hold: (provider, method, id) => {
    const held = fakeVm.holds.get(id)
    if (held?.provider !== provider || held.authentication !== method) {
      return 'invalid'
    }

    return Date.parse(held.expires_at) > Date.now() ? 'held' : 'expired'
  },
}

/**
 * A page save's credential changes, as the server makes them: the whole page is checked first
 * and nothing changes when it is refused (`validatePage`, then `applyCredentialChanges`, in
 * intake-server/src/agents/agent-page.service.ts).
 */
export function fakeApplyCredentials(input: AgentSettingsUpdateDto) {
  const problems = checkAgentSettingsPage(input, vmFacts)
  if (problems.length > 0) {
    throw new IntakeRequestError(422, 'invalid_agent_settings', undefined, undefined, problems)
  }
  for (const provider of PROVIDERS) {
    for (const method of METHODS) {
      const change = input.credentials?.[provider]?.[method]
      if (!change) {
        continue
      }
      if ('remove' in change) {
        fakeVm.inUse[provider][method] = null
        continue
      }
      fakeVm.holds.delete(change.hold_id)
      fakeVm.inUse[provider][method] = { version: change.hold_id, at: new Date().toISOString() }
      if (provider === 'codex' && method === 'subscription') {
        // Like the real VM, a sign-in forgets the last check, so the next reads say checking.
        fakeVm.codexForgotten = true
        fakeVm.codexCheckEndsAt = Date.now() + CODEX_CHECK_MS
      }
    }
  }
}
