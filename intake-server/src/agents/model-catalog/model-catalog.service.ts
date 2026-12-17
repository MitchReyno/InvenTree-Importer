// The `agent_model_catalog` rows: what the worker writes about each read, and what the API reads.
// Every worker write takes its time from the caller, so the schedule runs on a controlled clock.
import type { Pool, PoolClient } from 'pg'
import type { AgentCatalogFailure, AgentCatalogModelDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import type {
  CatalogAuthentication,
  CatalogProvider,
  CatalogRead,
  CatalogReader,
} from './readers.ts'
import {
  insertCatalogRow,
  lockCatalogGenerations,
  lockCatalogSeqs,
  selectCatalogRefreshRequest,
  selectCatalogRows,
  updateCatalogFailure,
  updateCatalogGeneration,
  updateCatalogNotListed,
  updateCatalogRead,
  updateCatalogRequestCleared,
  updateStaleReadsCleared,
  updateCatalogReadEnded,
  updateCatalogReadDeferred,
  upsertCatalogReading,
} from './model-catalog.repository.ts'
import { RawRow } from '#/agents/model.ts'

export interface CatalogKey {
  provider: CatalogProvider
  authentication: CatalogAuthentication
}

export interface CatalogRow extends CatalogKey {
  models: AgentCatalogModelDto[] | null
  cliVersion: string | null
  source: 'cli' | 'api' | null
  readIn: 'vm' | 'host' | null
  attemptIn: 'vm' | 'host' | null
  readingIn: 'vm' | 'host' | null
  readAt: Date | null
  attemptedAt: Date | null
  failure: AgentCatalogFailure | null
  refreshRequestedAt: Date | null
  readingSince: Date | null
  signInGeneration: string | null
  latestGeneration: string | null
  staleSignIn: boolean
}

/** What a read saw when it started, so a request or invalidation during it isn't lost. */
export interface ReadStart {
  refreshSeq: string
  invalidationSeq: string
  generationSeq: string
}

/** A stored list is read again after this long. */
export const CATALOG_MAX_AGE_MS = 12 * 60 * 60 * 1000
/** A failed attempt is retried after this long. */
export const CATALOG_RETRY_MS = 5 * 60 * 1000

function keyParams(scope: CaptureBinding, key: CatalogKey) {
  return [scope.actorId, scope.targetId, scope.targetContextId, key.provider, key.authentication]
}

function catalogRow(row: RawRow): CatalogRow {
  return {
    provider: row.provider,
    authentication: row.authentication,
    models: row.models,
    cliVersion: row.cli_version,
    source: row.source,
    readIn: row.read_in,
    attemptIn: row.attempt_in,
    readingIn: row.reading_in,
    readAt: row.read_at,
    attemptedAt: row.attempted_at,
    failure: row.failure,
    refreshRequestedAt: row.refresh_requested_at,
    readingSince: row.reading_since,
    signInGeneration: row.sign_in_generation,
    latestGeneration: row.latest_generation,
    staleSignIn: row.stale_sign_in,
  }
}

/** Every row of the scope, for the API and the schedule. */
export async function readCatalogRows(
  connection: Pool | PoolClient,
  scope: CaptureBinding,
): Promise<CatalogRow[]> {
  const result = await selectCatalogRows(
    connection,
    scope.actorId,
    scope.targetId,
    scope.targetContextId,
  )
  return result.rows.map(catalogRow)
}

/**
 * The API's request: through the one function its role may execute on the table. It asks for a
 * read and leaves the list's sign-in mark as it is.
 */
export async function requestCatalogRefresh(
  pool: Pool,
  scope: CaptureBinding,
  key: CatalogKey,
): Promise<boolean> {
  const markStale = false
  const result = await selectCatalogRefreshRequest(pool, keyParams(scope, key), markStale)
  return result.rows[0].stale
}

/**
 * Marks a read as running and returns what it must still match when it publishes. Creates the row
 * for a provider read for the first time.
 */
export async function beginCatalogRead(
  pool: Pool,
  scope: CaptureBinding,
  key: CatalogKey,
  readIn: CatalogReader['readIn'],
  now: Date,
): Promise<ReadStart> {
  const result = await upsertCatalogReading(pool, keyParams(scope, key), now, readIn)
  const row = result.rows[0]
  return {
    refreshSeq: row.refresh_seq,
    invalidationSeq: row.invalidation_seq,
    generationSeq: row.generation_seq,
  }
}

/**
 * Records the newest sign-in generation seen for a key, on the locked row. A generation other than
 * the last one observed is a sign-in change: it marks the list stale, requests a read, and the
 * result says so. A stored list read under another sign-in is marked stale too. Any new
 * generation, the first included, advances `generation_seq`, which a read in flight must match.
 */
async function observeGenerationOn(
  client: PoolClient,
  scope: CaptureBinding,
  key: CatalogKey,
  generation: string,
  now: Date,
): Promise<boolean> {
  await insertCatalogRow(client, keyParams(scope, key))
  const prior = await lockCatalogGenerations(client, keyParams(scope, key))
  const {
    latest_generation: latest,
    sign_in_generation: signedIn,
    stale_sign_in: stale,
  } = prior.rows[0]
  const moved = latest !== generation
  const changed = latest !== null && moved
  const otherSignIn = signedIn !== null && signedIn !== generation
  await updateCatalogGeneration(
    client,
    keyParams(scope, key),
    generation,
    // Read under the row lock above, so the flag only ever turns on here.
    stale || changed || otherSignIn,
    // A changed generation asks for a refresh, unless one is already asked for.
    changed ? now : null,
    changed ? 1 : 0,
    moved ? 1 : 0,
  )
  return changed
}

export function observeCatalogGeneration(
  pool: Pool,
  scope: CaptureBinding,
  key: CatalogKey,
  generation: string,
  now: Date,
) {
  return transaction(pool, (client) => observeGenerationOn(client, scope, key, generation, now))
}

export interface PublishedRead extends CatalogRead {
  source: CatalogReader['source']
  readIn: CatalogReader['readIn']
}

/**
 * Stores a read's list in one transaction, but only while no invalidation came during the read
 * and, for a fenced reader, the reply's generation equals `current` (taken from the source just
 * before) and the row's latest observed one. Otherwise it records what it saw and discards the
 * reply, so an old sign-in's list never becomes current. A read that lists no models records
 * `not_listed` under the same fence and keeps the stored list.
 */
export async function publishCatalogRead(
  pool: Pool,
  scope: CaptureBinding,
  key: CatalogKey,
  read: PublishedRead,
  started: ReadStart,
  current: string | null,
  now: Date,
): Promise<'published' | 'discarded'> {
  return transaction(pool, async (client) => {
    const locked = await lockCatalogSeqs(client, keyParams(scope, key))
    // An invalidation, or a sign-in change a poll observed, since the read started.
    const row = locked.rows[0]
    const signInMoved =
      row?.invalidation_seq !== started.invalidationSeq ||
      row?.generation_seq !== started.generationSeq
    if (signInMoved) {
      return 'discarded'
    }
    if (current !== null) {
      await observeGenerationOn(client, scope, key, current, now)
      if (read.generation !== current) {
        return 'discarded'
      }
    }
    if (read.notListed) {
      const recorded = await updateCatalogNotListed(
        client,
        keyParams(scope, key),
        started.refreshSeq,
        now,
        read.readIn,
        read.generation,
        started.invalidationSeq,
        'not_listed',
      )
      return recorded.rowCount === 1 ? 'published' : 'discarded'
    }
    const stored = await updateCatalogRead(
      client,
      keyParams(scope, key),
      started.refreshSeq,
      JSON.stringify(read.models),
      read.cliVersion,
      read.source,
      read.readIn,
      now,
      read.generation,
      started.invalidationSeq,
      false,
    )
    return stored.rowCount === 1 ? 'published' : 'discarded'
  })
}

/** Records a failed attempt; the stored list, its read time and `stale_sign_in` stay. */
export async function recordCatalogFailure(
  pool: Pool,
  scope: CaptureBinding,
  key: CatalogKey,
  failure: AgentCatalogFailure,
  started: ReadStart,
  now: Date,
) {
  await updateCatalogFailure(pool, keyParams(scope, key), started.refreshSeq, now, failure)
}

/** A default discovery that reached the guest: the request it started from is answered. */
export async function endCatalogDiscovery(
  pool: Pool,
  scope: CaptureBinding,
  key: CatalogKey,
  started: ReadStart,
) {
  // The guest has said what its default is, so no sign-in change is left unconfirmed.
  await updateCatalogReadEnded(pool, keyParams(scope, key), started, false)
}

/** A default discovery the guest was too busy for: the request stays for the next round. */
export async function deferCatalogDiscovery(pool: Pool, scope: CaptureBinding, key: CatalogKey) {
  await updateCatalogReadDeferred(pool, keyParams(scope, key))
}

/** Clears a request no reader can answer, such as an API key with no route in the guest. */
export async function clearCatalogRequest(pool: Pool, scope: CaptureBinding, key: CatalogKey) {
  await updateCatalogRequestCleared(pool, keyParams(scope, key))
}

/** A worker that starts holds no read, so a read it never finished no longer reads as running. */
export async function clearStaleReads(pool: Pool, scope: CaptureBinding) {
  await updateStaleReadsCleared(pool, scope.actorId, scope.targetId, scope.targetContextId)
}

/**
 * Whether a key's row asks for a read now: requested, never read, stale with age, or failed. A
 * provider that lists no models for its sign-in on `readIn`'s route would answer the same, so it
 * waits the full age; another route's answer says nothing about this one.
 */
export function catalogReadDue(
  row: CatalogRow | undefined,
  now: Date,
  readIn: CatalogRow['attemptIn'],
) {
  if (!row) {
    return true
  }
  if (row.refreshRequestedAt !== null) {
    return true
  }
  const time = now.getTime()
  const sinceAttempt = row.attemptedAt === null ? Infinity : time - row.attemptedAt.getTime()
  const retryPassed = sinceAttempt >= CATALOG_RETRY_MS
  // A publish clears `failure`, so one that is set is the last attempt's.
  const lastFailed = row.failure !== null && row.attemptedAt !== null
  if (lastFailed && row.failure === 'not_listed' && row.attemptIn === readIn) {
    return sinceAttempt >= CATALOG_MAX_AGE_MS
  }
  if (row.readAt === null || lastFailed) {
    return retryPassed
  }
  return time - row.readAt.getTime() >= CATALOG_MAX_AGE_MS
}
