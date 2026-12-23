import { strictJson } from '@invimport/contracts/json'
// Where each profile and sign-in mode reads its model list, and the sign-in generation that list
// belongs to. The guest reads for shared-VM profiles; the session worker reads for host profiles.
import { createHmac } from 'node:crypto'
import { join } from 'node:path'
import type {
  AgentCatalogFailure,
  AgentCatalogModelDto,
  AgentSelectionDto,
} from '@invimport/contracts'
import { AgentChild } from '#/agents/child/child.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { CODEX_CONFIG, rejectHostCustomizations } from '#/agents/providers/codex.ts'
import { agentEnvironment, privateDirectory, type NativeAgentHost } from '#/agents/environment.ts'
import type { BridgeCatalogAnswer, BridgeCommandAnswer } from '#/agents/shared-vm/coordinator.ts'
import type { CredentialCommand } from '#/agents/shared-vm/credentials/credential-command.ts'
import { hostAgentProfile, vmAgentProfile } from '#/processing/sessions/session-policy.ts'
import { readClaudeCliModels, readCodexCliModels } from './cli-readers.ts'
import {
  CatalogReadError,
  claudeApiModels,
  claudeCliModels,
  codexModels,
  openAiModelIds,
} from './normalise.ts'

export type CatalogProvider = AgentSelectionDto['provider']
export type CatalogAuthentication = AgentSelectionDto['authentication']

/** One read's list, normalised, with the sign-in generation it was read under (null: none). */
export interface CatalogRead {
  generation: string | null
  cliVersion: string | null
  /** Where this read's list came from, when it can differ from its reader's `source`. */
  source?: 'cli' | 'api'
  models: AgentCatalogModelDto[]
  /**
   * The provider answered but lists no models for this sign-in; `models` is empty. It is recorded
   * through the same sign-in fence as a list, and stores none.
   */
  notListed?: true
}

export interface CatalogReader {
  readIn: 'vm' | 'host'
  source: 'cli' | 'api'
  /**
   * Whether the reader can say which sign-in a list belongs to. Without one (a host subscription,
   * whose sign-in the host CLI keeps for itself) a list is stored with no generation and no fence.
   */
  fenced: boolean
  /** Throws `CatalogReadError`; must stop and reap any process when `signal` aborts. */
  read(signal: AbortSignal, selectedVersion?: string): Promise<CatalogRead>
  /** The current sign-in generation, starting no CLI; null when the reader isn't fenced. */
  generation(signal: AbortSignal): Promise<string | null>
}

/** The bridge's catalogue reads and credential commands, or a test double. */
export interface GuestCatalog {
  modelCatalog(
    provider: CatalogProvider,
    versionId: string,
    signal?: AbortSignal,
    method?: CatalogAuthentication,
  ): Promise<BridgeCatalogAnswer>
  credentialCommand(
    command: CredentialCommand,
    budgetMs: number,
    cancel?: AbortSignal,
  ): Promise<BridgeCommandAnswer>
}

/** The guest's `list` answers in this, well inside the worker's generation read. */
const GUEST_LIST_MS = 4_000
/** A guest kind's generation with no default, so a sign-out marks the earlier list stale. */
const GUEST_SIGNED_OUT_GENERATION = 'signed-out'

/**
 * A guest failure; `not_listed` comes only from the worker's own reading of a reply. A signed-out
 * guest is the provider's answer; any other failure is kept, as the host's only sign of it.
 */
// TODO(#843): a busy guest's `unavailable` gains context here and opens the host's failure run.
function guestFailure(failure: AgentCatalogFailure) {
  if (failure === 'signed_out') {
    return new CatalogReadError(failure)
  }
  return new CatalogReadError(failure === 'not_listed' ? 'malformed' : failure, {
    context: { guest_failure: failure },
  })
}

/**
 * The version a guest list is read with: the kind's default, from the guest's `list`. Null when
 * there is no default, which reads as signed out. Any other answer is a failed read.
 */
async function guestDefaultVersion(
  catalog: GuestCatalog,
  provider: CatalogProvider,
  method: CatalogAuthentication,
  signal?: AbortSignal,
) {
  const command: CredentialCommand =
    method === 'api_key'
      ? { provider, kind: 'key', action: 'list' }
      : provider === 'claude'
        ? { provider, action: 'list', kind: 'token' }
        : { provider, action: 'list', kind: 'signin' }
  const answer = await catalog.credentialCommand(command, GUEST_LIST_MS, signal)
  if (answer.outcome === 'versions' && answer.kind === command.kind) {
    return answer.default.version_id
  }
  // A credential command already running defers the read: the guest's own answer.
  if (answer.outcome === 'busy') {
    throw new CatalogReadError('unavailable')
  }
  const context = { credential_list: answer.outcome }
  if (answer.outcome === 'timeout') {
    throw new CatalogReadError('timeout', { context })
  }
  if (answer.outcome === 'vm_unreachable' || answer.outcome === 'guest_outdated') {
    throw new CatalogReadError(answer.outcome, { context })
  }
  throw new CatalogReadError('unavailable', { context })
}

/**
 * The guest's list for one credential method, read by its credential process through the relay. Every
 * read is bound to a concrete version, the kind's default, and its generation is that version.
 */
export function guestReader(
  catalog: GuestCatalog,
  provider: CatalogProvider,
  method: CatalogAuthentication = 'subscription',
): CatalogReader {
  return {
    readIn: 'vm',
    source: 'cli',
    fenced: true,
    async read(signal, selectedVersion) {
      const versionId =
        selectedVersion ?? (await guestDefaultVersion(catalog, provider, method, signal))
      if (versionId === null) {
        throw new CatalogReadError('signed_out')
      }
      const answer = await catalog.modelCatalog(provider, versionId, signal, method)
      if (answer.kind === 'failure') {
        throw guestFailure(answer.failure)
      }
      const { raw, source, cliVersion } = answer.read
      const read = { generation: answer.read.versionId, cliVersion, source }
      if (method === 'api_key') {
        if (provider === 'codex') {
          if (
            source !== 'cli' ||
            !raw ||
            typeof raw !== 'object' ||
            !('pages' in raw) ||
            !Array.isArray(raw.pages) ||
            !('ids' in raw) ||
            !Array.isArray(raw.ids) ||
            !raw.ids.every((id) => typeof id === 'string')
          ) {
            throw new CatalogReadError('malformed')
          }
          return { ...read, models: codexModels(raw.pages, new Set<string>(raw.ids)) }
        }
        if (source !== 'api') {
          throw new CatalogReadError('malformed')
        }
      }
      if (!Array.isArray(raw)) {
        throw new CatalogReadError('malformed')
      }
      // Codex lists only from its app-server; Claude from the models endpoint, or its CLI.
      if (provider === 'codex') {
        if (source !== 'cli') {
          throw new CatalogReadError('malformed')
        }
        return { ...read, models: codexModels(raw) }
      }
      if (source === 'api') {
        return { ...read, models: claudeApiModels(raw) }
      }
      try {
        return { ...read, models: claudeCliModels(raw, 'not_listed') }
      } catch (error) {
        // A setup token, which the pinned CLI lists only aliases for.
        if (error instanceof CatalogReadError && error.code === 'not_listed') {
          return { ...read, models: [], notListed: true }
        }
        throw error
      }
    },
    async generation(signal) {
      return (
        (await guestDefaultVersion(catalog, provider, method, signal)) ??
        GUEST_SIGNED_OUT_GENERATION
      )
    },
  }
}

/** A directory of the worker's own for catalogue reads, so no CLI writes into a session's. */
async function scratch(host: NativeAgentHost) {
  return privateDirectory(join(host.stateRoot, 'model-catalog'))
}

function catalogSelection(
  provider: CatalogProvider,
  authentication: CatalogAuthentication,
): AgentSelectionDto {
  // No model is named: a catalogue read starts no turn.
  return { provider, authentication, model: 'catalog' }
}

/** The host Claude CLI's list for its own sign-in; never a models API. */
export function hostClaudeSubscriptionReader(host: NativeAgentHost): CatalogReader {
  return {
    readIn: 'host',
    source: 'cli',
    fenced: false,
    async read(signal) {
      const cwd = await scratch(host)
      const env = agentEnvironment(host, catalogSelection('claude', 'subscription'), cwd)
      const answer = await readClaudeCliModels(host.claudeExecutable, cwd, env, signal)
      return {
        generation: null,
        cliVersion: answer.cliVersion,
        models: claudeCliModels(answer.raw),
      }
    },
    generation: async () => null,
  }
}

function codexArgs(authentication: CatalogAuthentication) {
  const args = ['app-server', '--listen', 'stdio://']
  const config = {
    ...CODEX_CONFIG,
    forced_login_method: authentication === 'subscription' ? 'chatgpt' : 'api',
  }
  for (const [key, value] of Object.entries(config)) {
    args.push('-c', `${key}=${JSON.stringify(value)}`)
  }
  if (authentication === 'api_key') {
    args.push(
      '-c',
      'model_provider="bench_openai"',
      '-c',
      'model_providers.bench_openai={name="Bench OpenAI",base_url="https://api.openai.com/v1",env_key="OPENAI_API_KEY",wire_api="responses",requires_openai_auth=false}',
    )
  }
  return args
}

/** The host Codex app-server's `model/list` in the worker's dedicated home for that mode. */
export async function hostCodexPages(
  host: NativeAgentHost,
  authentication: CatalogAuthentication,
  signal: AbortSignal,
) {
  const cwd = await scratch(host)
  let env: NodeJS.ProcessEnv
  try {
    env = agentEnvironment(host, catalogSelection('codex', authentication), cwd)
  } catch (error) {
    // An API-key mode whose key is no longer configured; anything else is not a sign-in state.
    if (error instanceof NativeSessionError && error.code === 'agent_login_required') {
      throw new CatalogReadError('signed_out')
    }
    throw error
  }
  try {
    // Codex exits when its home is missing. A ChatGPT home is made by its sign-in, not here.
    if (authentication === 'api_key') {
      await privateDirectory(env.CODEX_HOME!)
    }
    await rejectHostCustomizations(env.CODEX_HOME!)
  } catch (error) {
    throw new CatalogReadError('unavailable', { cause: error })
  }
  const answer = await readCodexCliModels(
    () => new AgentChild(host.codexExecutable, codexArgs(authentication), cwd, env, signal),
  )
  if (!Array.isArray(answer.raw)) {
    throw new CatalogReadError('malformed')
  }
  return { cliVersion: answer.cliVersion, pages: answer.raw }
}

export function hostCodexSubscriptionReader(host: NativeAgentHost): CatalogReader {
  return {
    readIn: 'host',
    source: 'cli',
    fenced: false,
    async read(signal) {
      const { cliVersion, pages } = await hostCodexPages(host, 'subscription', signal)
      return { generation: null, cliVersion, models: codexModels(pages) }
    },
    generation: async () => null,
  }
}

/** The API key the worker holds for a provider, read each time so a changed key is seen. */
export type ApiKeySource = () => string | undefined

/** The worker's own key for API-key generations: an HMAC of the key, never the key. */
export function apiKeyGeneration(secret: string, provider: CatalogProvider, key: string) {
  const derived = createHmac('sha256', secret).update('bench-model-catalog/1').digest()
  return createHmac('sha256', derived)
    .update(provider + '\n' + key)
    .digest('hex')
    .slice(0, 32)
}

export async function openAiModels(key: string, fetcher: typeof fetch, signal: AbortSignal) {
  return openAiModelIds(
    await fetchJson(fetcher, OPENAI_MODELS, { authorization: 'Bearer ' + key }, signal),
  )
}

/** A provider models API's reply, bounded; `signed_out` when it refuses the key. */
async function fetchJson(
  fetcher: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
) {
  let response: Response
  try {
    response = await fetcher(url, { headers, redirect: 'error', signal })
  } catch (error) {
    throw new CatalogReadError(signal.aborted ? 'timeout' : 'unavailable', { cause: error })
  }
  // Body cleanup cannot delay or change an HTTP result already received.
  if (response.status === 401 || response.status === 403) {
    void response.body?.cancel().catch(() => undefined)
    throw new CatalogReadError('signed_out')
  }
  if (response.status !== 200) {
    void response.body?.cancel().catch(() => undefined)
    throw new CatalogReadError('unavailable', { context: { http_status: response.status } })
  }
  const text = await boundedText(response, signal)
  try {
    return strictJson(text, MAX_MODELS_API_BYTES)
  } catch (error) {
    throw new CatalogReadError('malformed', { cause: error })
  }
}

/**
 * Reads the body while counting its bytes, and cancels it at `MAX_MODELS_API_BYTES`, so an
 * oversized reply is refused before it is held in memory.
 */
async function boundedText(response: Response, signal: AbortSignal) {
  const reader = response.body?.getReader()
  if (!reader) {
    return ''
  }
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      size += value.byteLength
      if (size > MAX_MODELS_API_BYTES) {
        // Not awaited: a cancel that never settles must not hold the read open.
        void reader.cancel().catch(() => undefined)
        throw new CatalogReadError('malformed')
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof CatalogReadError) {
      throw error
    }
    throw new CatalogReadError(signal.aborted ? 'timeout' : 'unavailable', { cause: error })
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
  } catch (error) {
    throw new CatalogReadError('malformed', { cause: error })
  }
}

/** A models API page is a few hundred bytes per model; anything this large is refused. */
const MAX_MODELS_API_BYTES = 1024 * 1024
/** Pages of Anthropic's models API read before the answer is refused as malformed. */
const MAX_ANTHROPIC_PAGES = 10
const ANTHROPIC_MODELS = 'https://api.anthropic.com/v1/models'
const OPENAI_MODELS = 'https://api.openai.com/v1/models'

/**
 * The generation while no key is configured: a sign-in of its own, so removing a key marks the
 * list read with it stale.
 */
export const NO_API_KEY_GENERATION = 'no-api-key'

function keyGeneration(secret: string, provider: CatalogProvider, keySource: ApiKeySource) {
  const key = keySource()?.trim()
  return key ? apiKeyGeneration(secret, provider, key) : NO_API_KEY_GENERATION
}

function requireKey(keySource: ApiKeySource) {
  const key = keySource()?.trim()
  if (!key) {
    throw new CatalogReadError('signed_out')
  }
  return key
}

/** The `anthropic-version` every models-endpoint request sends; no beta header is sent. */
export const ANTHROPIC_VERSION = '2023-06-01'

/** The one credential header of a models-endpoint request: an API key, or a subscription token. */
export type AnthropicCredential = { apiKey: string } | { oauthToken: string }

function anthropicHeaders(credential: AnthropicCredential): Record<string, string> {
  if ('apiKey' in credential) {
    // TODO(#1065): an organisation-scoped key also needs `anthropic-workspace-id`, never sent.
    return { 'x-api-key': credential.apiKey, 'anthropic-version': ANTHROPIC_VERSION }
  }
  return {
    authorization: `Bearer ${credential.oauthToken}`,
    'anthropic-version': ANTHROPIC_VERSION,
  }
}

/**
 * Every page of Anthropic's `GET /v1/models` with one credential: the request shape the host key
 * reader, the guest's token check and the guest's list reads share. A 401 or 403 is `signed_out`.
 */
export async function anthropicModelPages(
  credential: AnthropicCredential,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<unknown[]> {
  const headers = anthropicHeaders(credential)
  const pages: unknown[] = []
  let after: string | undefined
  for (;;) {
    const query = new URLSearchParams({ limit: '1000', ...(after ? { after_id: after } : {}) })
    const page = await fetchJson(fetcher, `${ANTHROPIC_MODELS}?${query}`, headers, signal)
    pages.push(page)
    const body = page as Record<string, unknown> | null
    if (body?.has_more !== true) {
      return pages
    }
    if (typeof body.last_id !== 'string' || pages.length >= MAX_ANTHROPIC_PAGES) {
      throw new CatalogReadError('malformed')
    }
    after = body.last_id
  }
}

/** Anthropic's `GET /v1/models` with the key, every page. Never called with a subscription token. */
export function hostClaudeApiReader(
  secret: string,
  keySource: ApiKeySource,
  fetcher: typeof fetch = fetch,
): CatalogReader {
  return {
    readIn: 'host',
    source: 'api',
    fenced: true,
    async read(signal) {
      const key = requireKey(keySource)
      const pages = await anthropicModelPages({ apiKey: key }, fetcher, signal)
      return {
        generation: apiKeyGeneration(secret, 'claude', key),
        cliVersion: null,
        models: claudeApiModels(pages),
      }
    },
    generation: async () => keyGeneration(secret, 'claude', keySource),
  }
}

/**
 * Codex with an API key: the catalogue built into the pinned Codex version, with each model the
 * key may use marked from OpenAI's `GET /v1/models`, which gives IDs only.
 */
export function hostCodexApiReader(
  host: NativeAgentHost,
  secret: string,
  keySource: ApiKeySource,
  fetcher: typeof fetch = fetch,
): CatalogReader {
  return {
    readIn: 'host',
    source: 'cli',
    fenced: true,
    async read(signal) {
      const key = requireKey(keySource)
      const { cliVersion, pages } = await hostCodexPages(host, 'api_key', signal)
      const usable = await openAiModels(key, fetcher, signal)
      return {
        generation: apiKeyGeneration(secret, 'codex', key),
        cliVersion,
        models: codexModels(pages, usable),
      }
    },
    generation: async () => keyGeneration(secret, 'codex', keySource),
  }
}

/**
 * Where a profile reads a sign-in mode's list: in the guest, on the host, or nowhere, which keeps
 * the built-in list. VM profiles read both methods in the guest. A synthetic bridge serves
 * subscriptions only.
 * Host profiles read every mode. The API answers the built-in list for a mode with no route, so
 * a list stored under another profile is never served.
 */
export function catalogRoute(
  profileId: string | undefined,
  authentication: CatalogAuthentication,
): 'guest' | 'host' | undefined {
  if (vmAgentProfile(profileId)) {
    return 'guest'
  }
  const guestProfile = profileId === 'synthetic-session/1'
  if (guestProfile) {
    return authentication === 'subscription' ? 'guest' : undefined
  }
  return hostAgentProfile(profileId) ? 'host' : undefined
}

/**
 * The reader for each key under a worker's profile (`catalogRoute`). Host profiles read
 * subscriptions with the host CLI and API keys with the models APIs and the worker's own keys; a
 * guest route needs the paired bridge.
 */
export function profileCatalogReaders(options: {
  profileId: string
  host: NativeAgentHost
  secret: string
  guest?: GuestCatalog
  fetcher?: typeof fetch
}): (key: {
  provider: CatalogProvider
  authentication: CatalogAuthentication
}) => CatalogReader | undefined {
  const { host, secret, guest } = options
  const fetcher = options.fetcher ?? fetch

  const key = (name: string) => () => host.env[name]

  const readers = new Map<string, CatalogReader>()
  if (guest && catalogRoute(options.profileId, 'subscription') === 'guest') {
    readers.set('claude:subscription', guestReader(guest, 'claude'))
    readers.set('codex:subscription', guestReader(guest, 'codex'))
    if (catalogRoute(options.profileId, 'api_key') === 'guest') {
      readers.set('claude:api_key', guestReader(guest, 'claude', 'api_key'))
      readers.set('codex:api_key', guestReader(guest, 'codex', 'api_key'))
    }
  } else if (catalogRoute(options.profileId, 'subscription') === 'host') {
    readers.set('claude:subscription', hostClaudeSubscriptionReader(host))
    readers.set('codex:subscription', hostCodexSubscriptionReader(host))
    readers.set('claude:api_key', hostClaudeApiReader(secret, key('ANTHROPIC_API_KEY'), fetcher))
    readers.set('codex:api_key', hostCodexApiReader(host, secret, key('OPENAI_API_KEY'), fetcher))
  }
  return (catalogKey) => readers.get(catalogKey.provider + ':' + catalogKey.authentication)
}
