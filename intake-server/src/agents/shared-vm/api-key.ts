import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CREDENTIAL_COMMAND_BUDGET_MS } from '@invimport/contracts'
import { nativeAgentHost } from '#/agents/environment.ts'
import {
  anthropicModelPages,
  openAiModels,
  hostCodexPages,
} from '#/agents/model-catalog/readers.ts'
import { CatalogReadError, claudeApiModels } from '#/agents/model-catalog/normalise.ts'
import { trimModelsPage } from './credential-catalog.ts'
import {
  deleteVersion,
  isKeyCommand,
  type CommandRunner,
  type GuestCommandAnswer,
  type KeyResult,
  type RetireClient,
} from './credential-command.ts'
import {
  defaultOf,
  replaceDurably,
  VersionLimitError,
  type VersionStore,
} from './credential-versions.ts'
import type { GuestCatalogReader } from './model-catalog.ts'
import type { StatusProvider } from './provider-status.ts'

/** Both checks and catalogue reads use the host readers' bounded models requests. */
async function models(
  provider: StatusProvider,
  key: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
) {
  if (provider === 'codex') {
    const ids = await openAiModels(key, fetcher, signal)
    return { ids: [...ids], count: ids.size }
  }
  const pages = await anthropicModelPages({ apiKey: key }, fetcher, signal)
  return { pages: pages.map(trimModelsPage), count: claudeApiModels(pages).length }
}

function failure(error: unknown) {
  return error instanceof CatalogReadError && error.code === 'signed_out'
    ? 'refused'
    : 'unavailable'
}

function checks(store: VersionStore, id: string) {
  return join(store.directory, 'checks', id)
}

/** Only management creates a version's result directory. A late catalogue response
 * cannot recreate that directory after deletion. Each writer owns its temporary file. */
async function record(store: VersionStore, id: string, result: KeyResult) {
  const path = join(checks(store, id), 'last.json')
  const checked_at = new Date().toISOString()
  await replaceDurably(path, JSON.stringify({ result, checked_at }), path + '.' + randomUUID())
  return checked_at
}

async function checkedModels(
  provider: StatusProvider,
  store: VersionStore,
  id: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
) {
  const key = await store.readSecret(id)
  if (!key) {
    throw new CatalogReadError('signed_out')
  }
  const answer = await models(provider, key, fetcher, signal).catch(async (error: unknown) => {
    await record(store, id, failure(error))
    throw error
  })
  // The catalogue frame leaves the guest. Refuse a provider response echoing the key.
  if (JSON.stringify(answer).includes(key)) {
    await record(store, id, 'unavailable')
    throw new CatalogReadError('malformed')
  }
  await record(store, id, 'accepted')
  return answer
}

async function status(
  provider: StatusProvider,
  store: VersionStore,
  version_id: string,
): Promise<GuestCommandAnswer> {
  const version = (await store.list()).versions.find((item) => item.version_id === version_id)
  const base = { provider, kind: 'key', outcome: 'checked', version_id } as const
  if (!version) {
    return { ...base, result: 'missing', checked_at: null, saved_at: null }
  }
  const { checked_at, result } = JSON.parse(
    await readFile(join(checks(store, version_id), 'last.json'), 'utf8'),
  )
  if (
    !['accepted', 'refused', 'unavailable'].includes(result) ||
    typeof checked_at !== 'string' ||
    !Number.isFinite(Date.parse(checked_at))
  ) {
    throw new Error('invalid_key_check')
  }
  return { ...base, result, checked_at, saved_at: version.created_at }
}

export function keyRunner(
  provider: StatusProvider,
  store: VersionStore,
  keeper: RetireClient,
  fetcher: typeof fetch = fetch,
): CommandRunner {
  return async (command) => {
    if (!isKeyCommand(command) || provider !== command.provider) {
      throw new Error('invalid_credential_command')
    }
    const base = { provider, kind: 'key' } as const
    const signal = AbortSignal.timeout(CREDENTIAL_COMMAND_BUDGET_MS[provider] - 3000)
    if (command.action === 'list') {
      const list = await store.list()
      const versions = list.versions.map(({ version_id, created_at, checked, model_count }) => ({
        version_id,
        age_ms: Math.max(0, Date.now() - Date.parse(created_at)),
        checked,
        model_count,
      }))
      return { ...base, outcome: 'versions', default: defaultOf(list), versions }
    }
    if (command.action === 'check') {
      try {
        const { count } = await models(provider, command.key, fetcher, signal)
        let checked_at = ''
        const version_id = await store.createSecret({
          secret: command.key,
          checked: 'provider',
          modelCount: count,
          prepareCheck: async (id) => {
            await mkdir(checks(store, id), { recursive: true, mode: 0o700 })
            checked_at = await record(store, id, 'accepted')
          },
        })
        return {
          ...base,
          outcome: 'held',
          version_id,
          model_count: count,
          checked_at,
          checked: 'provider',
        }
      } catch (error) {
        if (error instanceof VersionLimitError) {
          return { ...base, outcome: 'version_limit' }
        }
        return failure(error) === 'refused'
          ? { ...base, outcome: 'refused' }
          : { provider, outcome: 'unavailable' }
      }
    }
    const { version_id } = command
    if (command.action === 'delete') {
      const outcome = await deleteVersion({ store, keeper }, version_id, command.in_use_row_exists)
      if (outcome !== 'deleted') {
        return { ...base, outcome }
      }
      await rm(checks(store, version_id), { recursive: true, force: true })
      return { ...base, outcome, version_id }
    }
    if (command.action === 'recheck') {
      try {
        await checkedModels(provider, store, version_id, fetcher, signal)
      } catch (error) {
        if (!(error instanceof CatalogReadError)) {
          throw error
        }
      }
    }
    return status(provider, store, version_id)
  }
}

/** The pinned CLI lists built-ins in a fresh private home. It never reads a sign-in. */
async function builtins(key: string, signal: AbortSignal) {
  const root = await mkdtemp(join(tmpdir(), 'key-catalog-'))
  try {
    const host = nativeAgentHost({
      PATH: process.env.PATH,
      HOME: root,
      INTAKE_AGENT_STATE_ROOT: root,
      OPENAI_API_KEY: key,
    })
    return await hostCodexPages(host, 'api_key', signal)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

export function keyCatalogReader(
  provider: StatusProvider,
  store: VersionStore,
  fetcher: typeof fetch = fetch,
  codex: typeof builtins = builtins,
): GuestCatalogReader {
  return {
    async read(signal, versionId, method) {
      if (method !== 'api_key') {
        throw new CatalogReadError('unavailable')
      }
      const answer = await checkedModels(provider, store, versionId, fetcher, signal)
      if ('pages' in answer) {
        return { versionId, source: 'api', cliVersion: null, raw: answer.pages }
      }
      const key = await store.readSecret(versionId)
      if (!key) {
        throw new CatalogReadError('signed_out')
      }
      const { pages, cliVersion } = await codex(key, signal)
      if (JSON.stringify({ pages, cliVersion }).includes(key)) {
        throw new CatalogReadError('malformed')
      }
      return { versionId, source: 'cli', cliVersion, raw: { pages, ids: answer.ids } }
    },
  }
}

export function catalogByMethod(
  subscription: GuestCatalogReader,
  key: GuestCatalogReader,
): GuestCatalogReader {
  return {
    read(signal, id, method) {
      return (method === 'api_key' ? key : subscription).read(signal, id, method)
    },
  }
}
