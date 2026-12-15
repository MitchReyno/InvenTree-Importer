import { CatalogReadError } from './normalise.ts'
import type { CatalogReader } from './readers.ts'
import {
  beginVersionRead,
  settleVersionRead,
  pruneVersionRows,
  type VersionKey,
  type VersionReadResult,
} from './vm-catalog.repository.ts'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { credentialResolutions, type CredentialResolution } from '../credential-holds.repository.ts'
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

export async function vmCatalogRows(pool: Pool) {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const choices = await credentialResolutions(client)
    const rows = await versionRows(client)
    return choices.map((choice) => projectVersion(choice, rows))
  })
}

/** Never reread the default during the provider call. Bind publication to the same ID. */
export async function readVersion(
  pool: Pool,
  key: VersionKey,
  reader: CatalogReader,
  signal: AbortSignal,
  now: () => Date,
) {
  const started = await beginVersionRead(pool, key, now())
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
    await settleVersionRead(client, started, result, now())
    await pruneVersionRows(client, key)
  })
}
