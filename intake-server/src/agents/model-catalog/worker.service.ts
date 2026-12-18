import { vmCatalogRows, readVersion } from './vm-catalog.service.ts'
import { clearStaleVersionReads, requestVersionRead } from './vm-catalog.repository.ts'
// The session worker's model catalogue schedule: when each provider's list is read, and how a
// read is published under the sign-in it belongs to.
import { clock, sleep, timeoutSignal } from '#/time/clock.ts'
import type { Pool } from 'pg'
import { VERSION_ID_PATTERN } from '#/agents/shared-vm/credentials/credential-versions.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { CatalogReadError, isProviderAnswer } from './normalise.ts'
import type { CatalogAuthentication, CatalogProvider, CatalogReader } from './readers.ts'
import {
  beginCatalogRead,
  catalogReadDue,
  clearCatalogRequest,
  clearStaleReads,
  deferCatalogDiscovery,
  endCatalogDiscovery,
  observeCatalogGeneration,
  publishCatalogRead,
  readCatalogRows,
  recordCatalogFailure,
  type CatalogKey,
  type CatalogRow,
} from './model-catalog.service.ts'
import { keyedFailureRun } from '#/events/failure-run.ts'
import { updateCatalogRefreshRequested } from './model-catalog.repository.ts'

/** How often a fenced reader's sign-in generation is checked: the stated detection window. */
export const CATALOG_GENERATION_POLL_MS = 60_000
/** A host read's own bound; a guest read is bounded by the coordinator's 20 s as well. */
const HOST_READ_MS = 25_000
const GENERATION_READ_MS = 5_000
/** Reads discarded for a sign-in change before the attempt is recorded as failed. */
const MAX_DISCARDED_READS = 3

/** A provider's current authentication, and whether it is on. */
export interface CatalogProviderSetting extends CatalogKey {
  enabled: boolean
}

export interface CatalogWorkerOptions {
  versioned?: boolean
  pool: Pool
  scope: CaptureBinding
  /** The reader for a key, or undefined where that mode has no route to its sign-in. */
  reader: (key: CatalogKey) => CatalogReader | undefined
  /** Each provider's current authentication, from the saved settings. */
  providers: () => Promise<CatalogProviderSetting[]>
  generationPollMs?: number
}

function sameKey(row: CatalogRow, key: CatalogKey) {
  return row.provider === key.provider && row.authentication === key.authentication
}

function failureCode(error: unknown) {
  if (error instanceof CatalogReadError) {
    return error.code
  }
  return 'unavailable' as const
}

/**
 * Reads on start for each enabled provider, then whenever a row is due (requested, never read,
 * 12 hours old, or 5 minutes after a failure), and polls fenced readers' sign-in generations.
 * Reads are one at a time per provider. `pass` runs one round; the caller runs it every
 * supervisor pass and on each notification, so a lost notification only delays a read.
 */
export function modelCatalogWorker(options: CatalogWorkerOptions) {
  const { pool, scope } = options
  const pollMs = options.generationPollMs ?? CATALOG_GENERATION_POLL_MS
  const stopping = new AbortController()
  const readRuns = keyedFailureRun({
    failed: 'model_catalog_read_retrying',
    recovered: 'model_catalog_read_recovered',
  })
  const initial = new Set<CatalogProvider>(['claude', 'codex'])
  const lastPoll = new Map<string, number>()
  const running = new Map<CatalogProvider, Promise<void>>()
  // Generation polls run apart from reads, so a long or failing read never delays one.
  const polling = new Map<CatalogProvider, Promise<boolean>>()
  // The CLI version each key's last admission-triggered request was for.
  const versionRequested = new Map<string, string>()
  let cleared: Promise<void> | undefined
  let discovering: Promise<void> | undefined
  let discoverAgain = false
  const discoveryStarted = new Map<string, number>()

  const keyName = (key: CatalogKey) => key.provider + ':' + key.authentication

  async function readKey(key: CatalogKey, reader: CatalogReader) {
    for (let discarded = 0; ; discarded++) {
      const started = await beginCatalogRead(pool, scope, key, reader.readIn, clock.wallNow())
      const readTimeout = timeoutSignal(HOST_READ_MS, { signal: stopping.signal })
      try {
        const read = await reader.read(readTimeout.signal)
        // Taken from the source just before storing: a change committed before this never lets
        // the reply become current.
        let current: string | null = null
        if (reader.fenced) {
          const genTimeout = generationTimeout()
          try {
            current = await reader.generation(genTimeout.signal)
          } finally {
            genTimeout.cancel()
          }
        }
        const outcome = await publishCatalogRead(
          pool,
          scope,
          key,
          { ...read, source: read.source ?? reader.source, readIn: reader.readIn },
          started,
          current,
          clock.wallNow(),
        )
        if (outcome === 'published') {
          // Only a published read is evidence this key's reads work again.
          readRuns.succeeded(keyName(key), { ...key })
          return
        }
        if (discarded + 1 >= MAX_DISCARDED_READS) {
          await recordCatalogFailure(pool, scope, key, 'unavailable', started, clock.wallNow())
          return
        }
      } catch (error) {
        if (stopping.signal.aborted) {
          return
        }
        // The row keeps only a code; the record keeps what failed, a read or its publication. A
        // provider's own answer is no failure of the read, and leaves any run as it was.
        if (!isProviderAnswer(error)) {
          readRuns.failed(keyName(key), { ...key, error })
        }
        const code = error instanceof ResearchReapPendingError ? 'unavailable' : failureCode(error)
        const timedOut = readTimeout.signal.aborted && !(error instanceof CatalogReadError)
        await recordCatalogFailure(
          pool,
          scope,
          key,
          timedOut ? 'timeout' : code,
          started,
          clock.wallNow(),
        )
        return
      } finally {
        readTimeout.cancel()
      }
    }
  }

  function generationTimeout() {
    return timeoutSignal(GENERATION_READ_MS, { signal: stopping.signal })
  }

  /**
   * Observes a fenced reader's generation once its poll interval has passed; true when it found
   * a different sign-in, which requested a read.
   */
  async function poll(key: CatalogKey, reader: CatalogReader) {
    const name = keyName(key)
    const now = clock.now()
    const last = lastPoll.get(name)
    if (!reader.fenced || (last !== undefined && now - last < pollMs)) {
      return false
    }
    lastPoll.set(name, now)
    const genTimeout = generationTimeout()
    try {
      const generation = await reader.generation(genTimeout.signal)
      if (generation === null) {
        return false
      }
      return await observeCatalogGeneration(pool, scope, key, generation, clock.wallNow())
    } catch {
      // An unreachable guest is seen by the next read; the poll changes nothing.
      return false
    } finally {
      genTimeout.cancel()
    }
  }

  async function serveProvider(
    setting: CatalogProviderSetting,
    rows: CatalogRow[],
    polled: Promise<boolean> | undefined,
  ) {
    const key = { provider: setting.provider, authentication: setting.authentication }
    const reader = options.reader(key)
    const row = rows.find((candidate) => sameKey(candidate, key))
    const firstRead = initial.delete(setting.provider) && setting.enabled
    if (!reader) {
      if (row?.refreshRequestedAt) {
        await clearCatalogRequest(pool, scope, key)
      }
      return
    }
    // A sign-in change this round's poll found requested a read, which isn't in `rows` yet.
    const signInChanged = (await polled) === true
    const requested = row?.refreshRequestedAt != null
    const due = setting.enabled ? catalogReadDue(row, clock.wallNow(), reader.readIn) : requested
    if (firstRead || signInChanged || due) {
      await readKey(key, reader)
    }
  }

  /**
   * A scope request stands where no version read can answer: no version is known yet, or a
   * sign-in change is unconfirmed. Asking the guest for the kind's default records it, and a
   * failure is kept on the scope's row.
   */
  /**
   * A request is due at once. A sign-in change no discovery has confirmed is asked about again at
   * the poll's pace, counted from the last discovery this worker started, whatever its outcome.
   */
  function discoveryDue(row: CatalogRow) {
    if (row.refreshRequestedAt) {
      return true
    }
    const last = discoveryStarted.get(keyName(row)) ?? Number.NEGATIVE_INFINITY

    return row.staleSignIn && clock.now() - last >= pollMs
  }

  async function discoverDefaults() {
    if (stopping.signal.aborted) {
      return
    }
    const rows = await readCatalogRows(pool, scope)
    for (const row of rows) {
      if (!discoveryDue(row) || stopping.signal.aborted) {
        continue
      }
      const key = { provider: row.provider, authentication: row.authentication }
      const reader = options.reader(key)
      if (!reader) {
        await clearCatalogRequest(pool, scope, key)
        continue
      }
      discoveryStarted.set(keyName(key), clock.now())
      const started = await beginCatalogRead(pool, scope, key, reader.readIn, clock.wallNow())
      // A stop that came during that write: nothing is asked, and the request stays.
      if (stopping.signal.aborted) {
        await deferCatalogDiscovery(pool, scope, key)
        return
      }
      const genTimeout = generationTimeout()
      try {
        const found = await reader.generation(genTimeout.signal)
        // The list of the version the guest named is read in this round.
        if (found && VERSION_ID_PATTERN.test(found)) {
          await requestVersionRead(pool, { ...key, version_id: found })
        }
        await endCatalogDiscovery(pool, scope, key, started)
      } catch (error) {
        if (stopping.signal.aborted) {
          return
        }
        // A guest busy with a credential command is reachable: ask again next round.
        if (
          error instanceof CatalogReadError &&
          !error.unexpected &&
          error.code === 'unavailable'
        ) {
          await deferCatalogDiscovery(pool, scope, key)
          continue
        }
        const timedOut = genTimeout.signal.aborted && !(error instanceof CatalogReadError)
        const code = timedOut ? 'timeout' : failureCode(error)
        await recordCatalogFailure(pool, scope, key, code, started, clock.wallNow())
      } finally {
        genTimeout.cancel()
      }
    }
  }

  /**
   * One discovery at a time, since the guest answers a second `list` command as busy. Rounds that
   * arrive meanwhile share one follow-up, which sees any request the first did not start from.
   */
  function discoverInTurn() {
    if (discovering) {
      discoverAgain = true
      return discovering
    }

    const run = async () => {
      do {
        discoverAgain = false
        await discoverDefaults()
      } while (discoverAgain && !stopping.signal.aborted)
    }

    discovering = run().finally(() => {
      discovering = undefined
    })
    return discovering
  }

  async function versionPass() {
    const rows = await vmCatalogRows(pool)
    for (const provider of ['claude', 'codex'] as const) {
      if (running.has(provider)) {
        continue
      }
      const due = rows.filter((row) => {
        if (row.provider !== provider || !row.latestGeneration) {
          return false
        }
        // An earlier list is for display only. Its age cannot delay the selected version.
        return catalogReadDue(
          row.staleSignIn ? { ...row, readAt: null } : row,
          clock.wallNow(),
          'vm',
        )
      })
      if (!due.length) {
        continue
      }

      const run = async () => {
        for (const row of due) {
          if (stopping.signal.aborted) {
            return
          }
          const key = { provider, authentication: row.authentication }
          const reader = options.reader(key)
          if (!reader || !row.latestGeneration) {
            continue
          }
          const readTimeout = timeoutSignal(HOST_READ_MS, { signal: stopping.signal })
          try {
            await readVersion(
              pool,
              { ...key, version_id: row.latestGeneration },
              reader,
              readTimeout.signal,
            )
            readRuns.succeeded(keyName(key), { ...key })
          } catch (error) {
            readRuns.failed(keyName(key), { ...key, error })
          } finally {
            readTimeout.cancel()
          }
        }
      }

      running.set(
        provider,
        run().finally(() => running.delete(provider)),
      )
    }
  }

  /** One round. A provider still reading from an earlier round is left to finish. */
  async function pass() {
    if (stopping.signal.aborted) {
      return
    }
    if (options.versioned) {
      cleared ??= Promise.all([clearStaleVersionReads(pool), clearStaleReads(pool, scope)]).then(
        () => undefined,
        (error: unknown) => {
          cleared = undefined
          throw error
        },
      )
      await cleared
      await discoverInTurn()
      return versionPass()
    }
    cleared ??= clearStaleReads(pool, scope).catch((error: unknown) => {
      cleared = undefined
      throw error
    })
    await cleared
    const [settings, rows] = await Promise.all([options.providers(), readCatalogRows(pool, scope)])
    for (const setting of settings) {
      const polled = startPoll(setting, rows)
      if (running.has(setting.provider)) {
        continue
      }
      const provider = setting.provider
      const key = { provider, authentication: setting.authentication }
      const work = serveProvider(setting, rows, polled)
        // TODO(#835): a failed store after a failed read joins the read's run and writes nothing.
        .catch((error: unknown) => readRuns.failed(keyName(key), { ...key, error }))
        .finally(() => running.delete(provider))
      running.set(setting.provider, work)
    }
  }

  /**
   * Starts a generation poll for a provider whose list the API may serve: an enabled provider, or
   * a disabled one with a stored list. It runs beside any read of that provider.
   */
  function startPoll(setting: CatalogProviderSetting, rows: CatalogRow[]) {
    const key = { provider: setting.provider, authentication: setting.authentication }
    const reader = options.reader(key)
    const stored = rows.some((row) => sameKey(row, key) && row.models !== null)
    if (!reader || polling.has(setting.provider) || !(setting.enabled || stored)) {
      return undefined
    }
    const polled = poll(key, reader).finally(() => polling.delete(setting.provider))
    polling.set(setting.provider, polled)
    return polled
  }

  /**
   * Requests a read when a turn's admission reports a CLI version other than the stored list's,
   * once per version. A list from a models API has no CLI version to compare.
   */
  /** Requests for a reported version in flight, so overlapping admissions write one. */
  const versionRequests = new Map<string, Promise<void>>()

  async function cliVersionReported(
    provider: CatalogProvider,
    authentication: CatalogAuthentication,
    version: string,
  ) {
    const name = keyName({ provider, authentication })
    const requestName = name + '@' + version
    const inFlight = versionRequests.get(requestName)
    if (inFlight) {
      return inFlight
    }
    const request = requestForVersion(provider, authentication, version).finally(() =>
      versionRequests.delete(requestName),
    )
    versionRequests.set(requestName, request)
    return request
  }

  async function requestForVersion(
    provider: CatalogProvider,
    authentication: CatalogAuthentication,
    version: string,
  ) {
    const rows = options.versioned ? await vmCatalogRows(pool) : await readCatalogRows(pool, scope)
    const row = rows.find((candidate) => sameKey(candidate, { provider, authentication }))
    const name = keyName({ provider, authentication }) + (row?.latestGeneration ?? '')
    const unchanged = row?.cliVersion === version || versionRequested.get(name) === version
    if (!row?.models || row.source === 'api' || unchanged) {
      return
    }
    if (options.versioned) {
      if (row.latestGeneration) {
        await requestVersionRead(pool, {
          provider,
          authentication,
          version_id: row.latestGeneration,
        })
        versionRequested.set(name, version)
      }
      return
    }
    await updateCatalogRefreshRequested(
      pool,
      scope.actorId,
      scope.targetId,
      scope.targetContextId,
      provider,
      authentication,
      clock.wallNow(),
    )
    // Only once the request is saved, so a failed one is asked again by the next admission.
    versionRequested.set(name, version)
  }

  return {
    pass,
    cliVersionReported,
    /** Settles every read in flight; used by tests and shutdown. */
    async idle() {
      while (running.size || polling.size || discovering) {
        await Promise.allSettled([...running.values(), ...polling.values(), discovering])
      }
    },
    async close() {
      stopping.abort()
      const bound = new AbortController()
      await Promise.race([
        Promise.allSettled([...running.values(), ...polling.values(), discovering]),
        sleep(HOST_READ_MS, { signal: bound.signal }).catch(() => undefined),
      ])
      bound.abort()
    },
  }
}

export type ModelCatalogWorker = ReturnType<typeof modelCatalogWorker>
