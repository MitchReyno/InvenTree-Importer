import { CatalogReadError } from './normalise.ts'
import type { CatalogReader } from './readers.ts'
import {
  beginVersionRead,
  storeVersionFailure,
  storeVersionList,
  pruneVersionRows,
  type VersionKey,
  type VersionReadResult,
  type VersionReadStart,
} from './vm-catalog.repository.ts'
import type { PoolClient } from 'pg'
import { clock } from '#/time/clock.ts'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import {
  credentialResolutions,
  type CredentialResolution,
} from '../credentials/credential-holds.repository.ts'
import { versionRows, type VersionRow } from './vm-catalog.repository.ts'
import type { CatalogRow } from './model-catalog.service.ts'

export function projectVersion(choice: CredentialResolution, rows: VersionRow[]): CatalogRow {
  const { provider, authentication, version_id } = choice
  const same = rows.filter(
    (row) => row.provider === provider && row.authentication === authentication,
  )
  const current = same.find((row) => row.version_id === version_id)
  const earlier = same
    .filter((row) => row.models && row.version_id !== version_id)
    .sort((a, b) => b.read_at!.getTime() - a.read_at!.getTime())[0]
  const list = current?.models || current?.failure === 'not_listed' ? current : earlier
  const signedOut = version_id === null
  return {
    provider,
    authentication,
    models: list?.models ?? null,
    source: list?.source ?? null,
    cliVersion: list?.cli_version ?? null,
    readAt: list?.read_at ?? null,
    attemptedAt: signedOut ? (choice.at ?? null) : (current?.attempted_at ?? null),
    readingSince: signedOut ? null : (current?.reading_since ?? null),
    failure: signedOut ? 'signed_out' : (current?.failure ?? null),
    refreshRequestedAt: signedOut ? null : (current?.refresh_requested_at ?? null),
    readIn: list?.models ? 'vm' : null,
    attemptIn: 'vm',
    readingIn: 'vm',
    signInGeneration: list?.version_id ?? null,
    latestGeneration: version_id,
    staleSignIn: Boolean(list?.models && list.version_id !== version_id),
  }
}

/**
 * On a VM profile the scope's row carries only default discovery: its request, its outcome, and
 * the mark of a sign-in change no discovery has confirmed yet. That mark leaves a stored list
 * unconfirmed. A discovery still outstanding shows as a read in progress. A failed discovery, which
 * a successful one clears, shows until a list read of the chosen version is attempted after it;
 * observing the default is not such an attempt. What another route left on the row is not shown.
 */
export function withDiscovery(version: CatalogRow, scope: CatalogRow | undefined): CatalogRow {
  if (!scope) {
    return version
  }
  const merged = {
    ...version,
    staleSignIn: version.staleSignIn || (scope.staleSignIn && version.models !== null),
  }
  const reading = scope.readingIn === 'vm' ? scope.readingSince : null
  const outstanding = scope.refreshRequestedAt ?? reading
  if (outstanding) {
    return { ...merged, refreshRequestedAt: version.refreshRequestedAt ?? outstanding }
  }
  const failedAt = scope.failure && scope.attemptIn === 'vm' ? scope.attemptedAt : null
  const readAttempt = version.latestGeneration ? (version.attemptedAt?.getTime() ?? 0) : 0
  if (failedAt && failedAt.getTime() > readAttempt) {
    return { ...merged, failure: scope.failure, attemptedAt: failedAt }
  }
  return merged
}

export async function vmCatalogRows(pool: Pool) {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const choices = await credentialResolutions(client)
    const rows = await versionRows(client)
    return choices.map((choice) => projectVersion(choice, rows))
  })
}

/**
 * Stores a read's result on its own version. A list, or the provider saying it lists none,
 * replaces what was stored; any other failure keeps the earlier list.
 */
export async function settleVersionRead(
  client: Pool | PoolClient,
  start: VersionReadStart,
  result: VersionReadResult,
) {
  const at = clock.wallNow()
  if (result.failure === null) {
    const { models, source, cliVersion } = result
    return storeVersionList(client, start, { failure: null, models, source, cliVersion }, at)
  }
  if (result.failure === 'not_listed') {
    const cleared = { failure: result.failure, models: null, source: null, cliVersion: null }
    return storeVersionList(client, start, cleared, at)
  }
  return storeVersionFailure(client, start, result.failure, at)
}

/** Never reread the default during the provider call. Bind publication to the same ID. */
export async function readVersion(
  pool: Pool,
  key: VersionKey,
  reader: CatalogReader,
  signal: AbortSignal,
) {
  const started = await beginVersionRead(pool, key, clock.wallNow())
  let result: VersionReadResult
  try {
    const read = await reader.read(signal, key.version_id)
    signal.throwIfAborted()
    if (read.generation !== key.version_id) {
      throw new CatalogReadError('malformed')
    }
    result = read.notListed
      ? { failure: 'not_listed' }
      : {
          failure: null,
          source: read.source ?? reader.source,
          cliVersion: read.cliVersion,
          models: read.models,
        }
  } catch (error) {
    result = {
      failure:
        error instanceof CatalogReadError ? error.code : signal.aborted ? 'timeout' : 'unavailable',
    }
  }
  await transaction(pool, async (client) => {
    await settleVersionRead(client, started, result)
    await pruneVersionRows(client, key)
  })
}
