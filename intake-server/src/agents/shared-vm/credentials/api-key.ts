import { clock, timeoutSignal } from '#/time/clock.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { safeGuestOutput } from '#/agents/guest-credential-output.ts'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CREDENTIAL_COMMAND_BUDGET_MS } from '@invimport/contracts'
import { nativeAgentHost } from '#/agents/environment.ts'
import {
  anthropicModelPages,
  openAiModels,
  hostCodexPages,
} from '#/agents/model-catalog/readers.ts'
import {
  CatalogReadError,
  anthropicModelCount,
  claudeApiModels,
  codexModels,
} from '#/agents/model-catalog/normalise.ts'
import { trimModelsPage } from './credential-catalog.ts'
import {
  deleteVersion,
  isKeyCommand,
  type CommandRunner,
  type GuestCommandAnswer,
  type KeyResult,
  type RetireClient,
  listedPages,
} from './credential-command.ts'
import {
  defaultOf,
  OWNER_ID_PATTERN,
  replaceDurably,
  syncDirectory,
  VersionLimitError,
  type VersionStore,
} from './credential-versions.ts'
import type { GuestCatalogReader } from '#/agents/shared-vm/model-catalog.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'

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
  return { pages: pages.map(trimModelsPage), count: anthropicModelCount(pages) }
}

function failure(error: unknown) {
  return error instanceof CatalogReadError && error.code === 'signed_out'
    ? 'refused'
    : 'unavailable'
}

function checks(store: VersionStore, id: string) {
  return join(store.directory, 'checks', id)
}

// Management and catalogue processes share the version's directory. Exclusive
// creation reserves a sequence before HTTP, even if the VM clock moves backwards.
// Keep the highest reservation across restarts. A crashed request leaves a gap.
async function reservations(directory: string) {
  return (await readdir(directory)).filter((name) => /^\d{18}\.seq$/.test(name)).sort()
}

async function checkOrder(directory: string) {
  for (let attempt = 0; attempt < 32; attempt++) {
    const names = await reservations(directory)
    const highest = names.at(-1)?.split('.')[0] ?? '0'
    const order = String(BigInt(highest) + 1n).padStart(18, '0')
    try {
      await writeFile(join(directory, order + '.seq'), '', { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        continue
      }
      throw error
    }
    // A paused process may have read a reservation that has since been pruned.
    const current = await reservations(directory)
    if (current.at(-1) !== order + '.seq') {
      continue
    }
    for (const old of names) {
      await rm(join(directory, old), { force: true })
    }
    return order
  }
  // No check ran. Do not return an earlier success as the result of this recheck.
  throw new Error('key_check_busy')
}

const marker = /^\d{18}\.(accepted|refused|unavailable)\.(-?\d{1,16})$/

async function results(directory: string) {
  return (await readdir(directory)).filter((name) => marker.test(name)).sort()
}

// Catalogue and management run in separate processes. As in the keeper's
// admission lock, the child locks the shared open file description and the
// parent keeps it until close. The guest already ships Python for egress.
async function withResultLock<T>(directory: string, action: () => Promise<T>): Promise<T> {
  const lock = await open(directory, 'r')
  try {
    const child = spawn(
      '/usr/bin/python3',
      ['-I', '-S', '-c', 'import fcntl; fcntl.flock(3, fcntl.LOCK_EX)'],
      {
        stdio: ['ignore', 'ignore', 'ignore', lock.fd],
        env: {},
        timeout: 3000,
      },
    )
    const [code] = await once(child, 'close')
    if (code !== 0) {
      throw new Error('key_result_lock_failed')
    }
    return await action()
  } finally {
    await lock.close()
  }
}

/** Publish a complete result by rename. The name contains all status fields so
 * pruning cannot break a concurrent status read after its directory listing. */
async function record(
  store: VersionStore,
  id: string,
  result: Exclude<KeyResult, 'missing'>,
  order: string,
) {
  const directory = checks(store, id)
  return withResultLock(directory, async () => publishResult(directory, order, result))
}

async function publishResult(
  directory: string,
  order: string,
  result: Exclude<KeyResult, 'missing'>,
) {
  const now = clock.epochMs()
  const name = order + '.' + result + '.' + now
  const path = join(directory, name)
  try {
    await replaceDurably(path, '')
  } catch (error) {
    // A failed directory sync can leave the renamed marker visible to status.
    await rm(path, { force: true })
    await rm(path + '.tmp', { force: true })
    await syncDirectory(directory)
    throw error
  }
  try {
    const published = await results(directory)
    for (const older of published.slice(0, -1)) {
      await rm(join(directory, older), { force: true })
    }
  } catch {
    // Publication is already durable. A later check retries pruning, and status
    // still selects the highest completed result if older files remain.
  }
  return new Date(now).toISOString()
}

async function requiredKey(store: VersionStore, id: string) {
  const key = await store.readSecret(id)
  if (!key) {
    throw new CatalogReadError('signed_out')
  }
  return key
}

async function checkedModels(
  provider: StatusProvider,
  store: VersionStore,
  id: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
) {
  const key = await requiredKey(store, id)
  const answer = await checkModelsForKey(provider, store, id, key, fetcher, signal).catch(
    async (error: unknown) => {
      // Deletion can remove the checks directory during HTTP or publication. Distinguish
      // that from a failed read of a still-present credential; never recreate its state.
      await requiredKey(store, id)
      throw error
    },
  )
  await requiredKey(store, id)
  return answer
}

async function checkModelsForKey(
  provider: StatusProvider,
  store: VersionStore,
  id: string,
  key: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
) {
  const order = await checkOrder(checks(store, id))
  const answer = await models(provider, key, fetcher, signal).catch(async (error: unknown) => {
    // readWithin combines peer closure with the provider deadline. Only the
    // deadline is a failed check. A known HTTP refusal still wins over closure.
    const deadline = signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
    const cancelled =
      signal.aborted && !deadline && error instanceof CatalogReadError && error.code === 'timeout'
    if (!cancelled) {
      await record(store, id, failure(error), order)
    }
    throw error
  })
  // The catalogue frame leaves the guest. Refuse a provider response echoing the key.
  if (!safeGuestOutput(answer, key)) {
    await record(store, id, 'unavailable', order)
    throw new CatalogReadError('malformed')
  }
  await record(store, id, 'accepted', order)
  return answer
}

async function status(
  provider: StatusProvider,
  store: VersionStore,
  version_id: string,
): Promise<GuestCommandAnswer> {
  const version = (await store.list('secret')).versions.find(
    (item) => item.version_id === version_id,
  )
  const base = { provider, kind: 'key', outcome: 'checked', version_id } as const
  if (!version) {
    return { ...base, result: 'missing', checked_at: null, saved_at: null }
  }
  const directory = checks(store, version_id)
  const published = await withResultLock(directory, () => results(directory))
  const last = published.at(-1)
  const [, result, time] = marker.exec(last ?? '') ?? []
  if (result !== 'accepted' && result !== 'refused' && result !== 'unavailable') {
    throw new Error('invalid_key_check')
  }
  const checked_at = new Date(Number(time)).toISOString()
  return { ...base, result, checked_at, saved_at: version.created_at }
}

const OWNER_FILE = 'owner'

async function readCheckOwner(directory: string): Promise<string | null> {
  try {
    const text = (await readFile(join(directory, OWNER_FILE), 'utf8')).trim()
    return OWNER_ID_PATTERN.test(text) ? text : null
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
}

// A keeper retirement is global. Only a version in this store can start one.
// The checks directory (with its owner file) survives removal until release succeeds,
// so an interrupted delete can finish without retiring an unknown ID or another DB's key.
async function deleteKey(
  store: VersionStore,
  keeper: RetireClient,
  id: string,
  ownerId: string | undefined,
) {
  const directory = checks(store, id)
  await mkdir(store.directory, { recursive: true, mode: 0o700 })
  const files = await readdir(store.directory)
  const hasDir = files.includes(id)
  const hasRecord = files.includes(id + '.json')
  let verifiedByChecks = false
  if (!hasRecord) {
    let hasChecks = true
    try {
      await readdir(directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        hasChecks = false
      } else {
        throw error
      }
    }
    if (!hasDir && !hasChecks) {
      return 'deleted'
    }
    if (ownerId !== undefined) {
      if (!hasChecks || (await readCheckOwner(directory)) !== ownerId) {
        return 'not_owned'
      }
      verifiedByChecks = true
    }
  }
  // Ownership alone never proves a run has released the version.
  const outcome = await deleteVersion({ store, keeper }, id, verifiedByChecks ? undefined : ownerId)
  if (outcome !== 'deleted') {
    return outcome
  }
  await rm(directory, { recursive: true, force: true })
  if (files.includes('checks')) {
    await syncDirectory(join(store.directory, 'checks'))
  }
  return 'deleted'
}

export async function sweepIncompleteKeys(store: VersionStore, keeper: RetireClient) {
  await store.sweepIncomplete(async (id) => {
    await deleteKey(store, keeper, id, undefined)
  })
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
    const timeout = timeoutSignal(CREDENTIAL_COMMAND_BUDGET_MS[provider] - 3000)
    const signal = timeout.signal
    try {
      if (command.action === 'list') {
        const list = await store.list('secret')
        const versions = list.versions.map(
          ({ version_id, created_at, checked, model_count, owner_id }) => ({
            version_id,
            age_ms: Math.max(0, clock.epochMs() - Date.parse(created_at)),
            checked,
            model_count,
            owner_id,
          }),
        )
        return { ...base, outcome: 'versions', default: defaultOf(list), versions }
      }
      if (command.action === 'check') {
        let prepared: string | undefined
        try {
          const listed = await models(provider, command.key, fetcher, signal)
          const count = listed.count
          let checked_at = ''
          const version_id = await store.createSecret({
            kind: 'key',
            secret: command.key,
            checked: 'provider',
            modelCount: count,
            ownerId: command.owner_id,
            prepareCheck: async (id) => {
              prepared = checks(store, id)
              await mkdir(prepared, { recursive: true, mode: 0o700 })
              await replaceDurably(join(prepared, OWNER_FILE), command.owner_id)
              checked_at = await record(store, id, 'accepted', await checkOrder(prepared))
              // The result syncs its own directory. Persist the new ID in its parent too.
              await syncDirectory(join(store.directory, 'checks'))
            },
          })
          return {
            ...base,
            outcome: 'held',
            version_id,
            model_count: count,
            checked_at,
            checked: 'provider',
            // TODO(#1230): an OpenAI key's check reads only IDs, so it has no list to show before Save.
            models_pages: listed.pages ? listedPages(listed.pages, command.key) : null,
          }
        } catch (error) {
          if (prepared) {
            await rm(prepared, { recursive: true, force: true })
          }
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
        const outcome = await deleteKey(store, keeper, version_id, command.owner_id)
        if (outcome !== 'deleted') {
          return { ...base, outcome }
        }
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
      return await status(provider, store, version_id)
    } finally {
      timeout.cancel()
    }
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

/** Key-bearing CLI diagnostics never become guest log context, even on an RPC failure. */
async function keyCliPages(read: typeof builtins, key: string, signal: AbortSignal) {
  try {
    return await read(key, signal)
  } catch (error) {
    if (error instanceof ResearchReapPendingError) {
      throw new ResearchReapPendingError()
    }
    throw new CatalogReadError(error instanceof CatalogReadError ? error.code : 'unavailable', {
      context: { operation: 'key_catalogue_cli' },
    })
  }
}

/** Only the fields codexModels consumes cross the paired catalogue boundary. */
function compactCodexPages(models: ReturnType<typeof codexModels>) {
  if (!models.length) {
    return []
  }
  return [
    {
      data: models.map((model) => ({
        model: model.id,
        displayName: model.name,
        hidden: false,
        isDefault: model.default,
        supportedReasoningEfforts: model.efforts.map((reasoningEffort) => ({ reasoningEffort })),
        defaultReasoningEffort: model.default_effort,
      })),
    },
  ]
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
      if (answer.pages) {
        claudeApiModels(answer.pages)
        return { versionId, source: 'api', cliVersion: null, raw: answer.pages }
      }
      const key = await store.readSecret(versionId)
      if (!key) {
        throw new CatalogReadError('signed_out')
      }
      const listed = await keyCliPages(codex, key, signal).catch(async (error: unknown) => {
        // A pending reap still owns a child and must retain its cleanup outcome.
        if (!(error instanceof ResearchReapPendingError)) {
          await requiredKey(store, versionId)
        }
        throw error
      })
      await requiredKey(store, versionId)
      const models = codexModels(listed.pages)
      const pages = compactCodexPages(models)
      const cliVersion = listed.cliVersion
      if (!safeGuestOutput({ pages, cliVersion }, key)) {
        throw new CatalogReadError('malformed')
      }
      // Only visible built-ins need availability marks in the bounded guest frame.
      const available = new Set(answer.ids)
      const ids = models.filter((model) => available.has(model.id)).map((model) => model.id)
      return { versionId, source: 'cli', cliVersion, raw: { pages, ids } }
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
