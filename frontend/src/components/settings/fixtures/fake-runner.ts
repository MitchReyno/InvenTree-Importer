import type {
  AgentCredentialMethod,
  AgentProviderId,
  AgentReadinessDto,
  AgentSettingsDto,
  AgentSettingsUpdateDto,
  CodexHoldCommandDto,
  CodexHoldPollDto,
  CredentialCheckDto,
  CredentialReleaseDto,
  ProviderCheckDto,
  ProviderCheckResultDto,
} from '@invimport/contracts'
import { checkAgentSettingsPage } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { holdId } from '#/test/credential-api'
import { credentialVm } from '#/test/credential-vm'
import { CLAUDE_MODELS } from '#/test/model-catalog'

/** The Claude token in use when the fixture opens. */
const FIRST_TOKEN = holdId(4096)

/**
 * The fixture's stand-in for the agent VM: the read-only provider status, the credential checks
 * the dialogs send through the intake API, and what a page save puts in use. Holds, logins and
 * saves follow the shared model in `#/test/credential-vm`, which cites the server code for each
 * rule. Staged for the demo: a pasted credential is held unless its text contains `refused`, and
 * a ChatGPT sign-in is approved before the third status read after its start.
 */
export const fakeVm = {
  vm: credentialVm({ inUse: { claude: { subscription: FIRST_TOKEN } } }),
  /** When each credential in use was saved. */
  savedAt: new Map<string, string>([[FIRST_TOKEN, '2026-11-24T02:10:00.000Z']]),
  /** How often the pending ChatGPT login's status was read. */
  polls: 0,
  /** When the VM last checked Codex, and when a check it is running finishes. */
  codexCheckedAt: Date.now() - 4 * 60_000,
  codexCheckEndsAt: 0,
  /** A sign-in change forgot the last check, and none has finished since. */
  codexForgotten: false,
  /** Staged: the credentials whose last turn couldn't sign in, the opening token among them. */
  turnRefused: new Set<string>([FIRST_TOKEN]),
}

type InUse = { version: string; at: string } | null

function inUse(provider: AgentProviderId, method: AgentCredentialMethod): InUse {
  const version = fakeVm.vm.inUse(provider, method)

  return version === null ? null : { version, at: fakeVm.savedAt.get(version) ?? '' }
}

/**
 * A provider's subscription as the server's records show it: left out while nothing was ever
 * chosen for it, as `credentialStatus` in the intake server's credential status service does.
 */
function subscriptionRecord(provider: AgentProviderId) {
  if (fakeVm.vm.facts.presence(provider, 'subscription') === 'unknown') {
    return {}
  }

  return { subscription: inUse(provider, 'subscription')?.version ?? null }
}

/** How long the fake VM's Codex check takes, like `account/read` on the real one. */
const CODEX_CHECK_MS = 1500

/** Check again: the fake VM starts a Codex check unless one is running. */
function fakeCodexCheck() {
  if (Date.now() >= fakeVm.codexCheckEndsAt) {
    fakeVm.codexCheckEndsAt = Date.now() + CODEX_CHECK_MS
  }
}

function keyStatus(key: InUse, checkedAt: string) {
  if (!key) {
    return { state: 'unknown' as const, version_id: null, saved_at: null, checked_at: null }
  }

  return {
    state: 'saved' as const,
    version_id: key.version,
    saved_at: key.at,
    checked_at: checkedAt,
  }
}

function codexStatus(now: number) {
  if (fakeVm.codexForgotten && inUse('codex', 'subscription')) {
    return { state: 'unknown' as const, reason: 'checking' as const, last_sign_in_failure: null }
  }

  return {
    state: inUse('codex', 'subscription') ? ('signed_in' as const) : ('signed_out' as const),
    checked_at: new Date(fakeVm.codexCheckedAt).toISOString(),
    refreshing: fakeVm.codexCheckEndsAt > now,
    last_sign_in_failure: null,
  }
}

/** The read-only status the intake API reports, from the fake VM's state. */
/** `settingsRevision`: the fixture's saved settings, which the credentials in use belong to. */
export function fakeProviderStatus(settingsRevision: string) {
  const now = Date.now()
  if (fakeVm.codexCheckEndsAt && now >= fakeVm.codexCheckEndsAt) {
    fakeVm.codexCheckedAt = fakeVm.codexCheckEndsAt
    fakeVm.codexCheckEndsAt = 0
    fakeVm.codexForgotten = false
  }
  const checkedAt = new Date(now).toISOString()
  const claude = {
    subscription: inUse('claude', 'subscription'),
    api_key: inUse('claude', 'api_key'),
  }
  const codex = { subscription: inUse('codex', 'subscription'), api_key: inUse('codex', 'api_key') }

  return {
    credentials: {
      settings_revision: settingsRevision,
      claude: {
        ...subscriptionRecord('claude'),
        api_key: keyStatus(claude.api_key, checkedAt),
      },
      codex: {
        ...subscriptionRecord('codex'),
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

/**
 * Whether agents can run, as `projectReadiness` in the intake server's agent readiness service
 * decides it. Of its reasons the fixture has three: a provider is off, the method it is set to has
 * no credential in use, or the last turn on that same credential couldn't sign in. A method never
 * chosen is unknown and counts for nothing, and a default provider that is off is not reported.
 */
export function fakeReadiness(
  settings: Pick<AgentSettingsDto, 'providers' | 'default_provider'>,
): AgentReadinessDto {
  function reason(provider: AgentProviderId) {
    const { enabled, authentication } = settings.providers[provider]
    if (!enabled) {
      return 'off'
    }
    if (fakeVm.vm.facts.presence(provider, authentication) === 'unknown') {
      return undefined
    }
    const version = fakeVm.vm.inUse(provider, authentication)
    if (version === null) {
      return 'missing'
    }
    return fakeVm.turnRefused.has(version) ? 'turn_refused' : undefined
  }

  const claude = reason('claude')
  const codex = reason('codex')
  if (claude && codex) {
    return { state: 'no_provider_can_run', reasons: { claude, codex } }
  }
  const provider = settings.default_provider
  const blocked = provider ? reason(provider) : undefined
  if (provider && blocked && blocked !== 'off') {
    return { state: 'default_cannot_run', provider, reason: blocked }
  }
  return { state: 'ready' }
}

/** How long the fake VM takes over a credential command, and over a check with the provider. */
const COMMAND_MS = 500
const CHECK_MS = 1400

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The providers the fake worker is running a command for. */
const working = new Set<AgentProviderId>()

/**
 * Runs one command through the worker, which takes one a provider at a time (`perform` in
 * intake-server/src/agents/credentials/credential-command-channel.ts). A command that arrives
 * while another runs is answered at once, by the model: from its receipt, or refused as busy.
 */
async function worked<T>(provider: AgentProviderId, ms: number, run: () => T): Promise<T> {
  if (working.has(provider)) {
    let answer: () => T
    try {
      const value = run()
      answer = () => value
    } catch (error) {
      answer = () => {
        throw error
      }
    }
    await delay(COMMAND_MS)

    return answer()
  }
  working.add(provider)
  const free = fakeVm.vm.occupy(provider)
  try {
    await delay(ms)
  } finally {
    free()
    working.delete(provider)
  }

  return run()
}

/** The dialogs' credential checks, as the in-memory agents client answers them. */
export const fakeCredentialCommands = {
  checkCredential: (input: CredentialCheckDto) => {
    const text = 'token' in input ? input.token : input.key

    return worked(input.provider, CHECK_MS, () =>
      fakeVm.vm.check(
        { provider: input.provider, authentication: input.authentication },
        input.idempotency_key,
        !text.includes('refused'),
        input.provider === 'claude' ? CHECKED_MODELS.length : 9,
        CHECKED_MODELS,
      ),
    )
  },
  /**
   * Check again, as `checkProvider` in the intake server's provider check service answers it: a
   * version no longer in use is refused, a ChatGPT sign-in starts its account check and answers
   * `checking`, and a key or token is checked before the answer.
   */
  // TODO(#1027): takes no worker slot, compares the version once and asks for no list read.
  checkProvider: async (
    provider: AgentProviderId,
    check: ProviderCheckDto,
  ): Promise<ProviderCheckResultDto> => {
    await delay(COMMAND_MS)
    if (fakeVm.vm.inUse(provider, check.authentication) !== check.version_id) {
      throw new IntakeRequestError(409, 'credential_changed')
    }
    const signIn = provider === 'codex' && check.authentication === 'subscription'
    if (signIn) {
      fakeCodexCheck()
    }

    return { provider, ...check, result: signIn ? 'checking' : 'accepted' }
  },
  releaseCredential: async (input: CredentialReleaseDto) => {
    await delay(COMMAND_MS)

    return fakeVm.vm.release(input.hold_id)
  },
  codexHoldCommand: (input: CodexHoldCommandDto) =>
    worked('codex', COMMAND_MS, () => {
      if (input.action === 'cancel') {
        return fakeVm.vm.cancelLogin(input.idempotency_key, input.login_id)
      }
      const started = fakeVm.vm.startLogin(input.idempotency_key)
      fakeVm.polls = 0

      return started
    }),
  codexHoldStatus: (input: CodexHoldPollDto) =>
    worked('codex', COMMAND_MS, () => {
      const answer = fakeVm.vm.pollLogin(input.login_id, 'BENCH-4821')
      // Staged: nobody approves the code in ChatGPT here, so the fixture does once the worker has
      // taken two polls, and the third finds the sign-in.
      if ('state' in answer && answer.state === 'pending') {
        fakeVm.polls += 1
        if (fakeVm.polls === 2) {
          fakeVm.vm.operator('approved')
        }
      }

      return answer
    }),
}

/**
 * A page save's credential changes, as the server makes them: the whole page is checked first
 * and nothing changes when it is refused (`validatePage`, then `applyCredentialChanges`, in
 * intake-server/src/agents/agent-page.service.ts).
 */
export function fakeApplyCredentials(input: AgentSettingsUpdateDto) {
  const problems = checkAgentSettingsPage(input, fakeVm.vm.facts)
  if (problems.length > 0) {
    throw new IntakeRequestError(422, 'invalid_agent_settings', undefined, undefined, problems)
  }
  const applied = fakeVm.vm.apply(input)
  for (const { provider, authentication } of applied) {
    const version = fakeVm.vm.inUse(provider, authentication)
    if (version === null) {
      continue
    }
    fakeVm.savedAt.set(version, new Date().toISOString())
    if (provider === 'codex' && authentication === 'subscription') {
      // Like the real VM, a sign-in forgets the last check, so the next reads say checking.
      fakeVm.codexForgotten = true
      fakeVm.codexCheckEndsAt = Date.now() + CODEX_CHECK_MS
    }
  }

  return applied
}

/** The models a Claude check in the fixture reads: today's current models, without older ones. */
export const CHECKED_MODELS = CLAUDE_MODELS.filter((model) => !model.older)
