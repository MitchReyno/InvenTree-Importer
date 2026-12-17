import { requestVersionRead } from './vm-catalog.repository.ts'
import { vmCatalogRows, withDiscovery } from './vm-catalog.service.ts'
import { vmAgentProfile } from '#/processing/sessions/session-policy.ts'
// `GET /api/v1/agents/models` and `POST /api/v1/agents/models/refresh`. The API reads the rows the
// worker wrote and may only request a read; the catalogue never changes a saved setting.
import type { Pool } from 'pg'
import {
  BUILT_IN_MODEL_CATALOG,
  type AgentModelCatalogDto,
  type AgentModelCatalogRefreshDto,
  type AgentModelCatalogRefreshReceiptDto,
  type AgentProviderCatalogDto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { readAgentSettings } from '#/agents/settings.service.ts'
import { catalogRoute, type CatalogAuthentication, type CatalogProvider } from './readers.ts'
import { readCatalogRows, requestCatalogRefresh, type CatalogRow } from './model-catalog.service.ts'

/**
 * What of a row belongs to the route this profile reads on: the list only when it was read there,
 * the last attempt only when it ran there, and a read in progress only when it runs there. A
 * request is the active route's to answer. Another route's parts are left out, as never read.
 */
function routeView(row: CatalogRow, readIn: 'vm' | 'host'): CatalogRow {
  const ownList = row.readIn === readIn
  const ownAttempt = row.attemptIn === readIn
  const ownRead = row.readingIn === readIn
  return {
    ...row,
    models: ownList ? row.models : null,
    cliVersion: ownList ? row.cliVersion : null,
    source: ownList ? row.source : null,
    readIn: ownList ? row.readIn : null,
    readAt: ownList ? row.readAt : null,
    staleSignIn: ownList && row.staleSignIn,
    attemptedAt: ownAttempt ? row.attemptedAt : null,
    failure: ownAttempt ? row.failure : null,
    readingSince: ownRead ? row.readingSince : null,
  }
}

function iso(time: Date | null) {
  return time === null ? null : time.toISOString()
}

/** Whether the last attempt failed: a publish clears `failure`, so one that is set is the last's. */
function lastAttemptFailed(row: CatalogRow) {
  return row.failure !== null && row.attemptedAt !== null
}

/** Whether the last attempt found the provider lists no models for this sign-in. */
function notListed(row: CatalogRow | undefined) {
  return row !== undefined && lastAttemptFailed(row) && row.failure === 'not_listed'
}

/** Whether a read of this list is requested or running, whatever the stored list's state. */
function readUnderway(row: CatalogRow | undefined) {
  return row?.refreshRequestedAt != null || row?.readingSince != null
}

function catalogState(row: CatalogRow | undefined): AgentProviderCatalogDto['state'] {
  const reading = readUnderway(row)
  // The provider's own answer under the current sign-in, so it stands over any stored list, and a
  // reread shows the built-in list until it lands.
  if (notListed(row)) {
    return reading ? 'reading' : 'not_listed'
  }
  if (!row?.models) {
    return reading ? 'reading' : 'never_read'
  }
  // A list from an earlier sign-in stays marked, through a reread and its failure, until a list
  // read under the current one is published.
  if (row.staleSignIn) {
    return 'stale_sign_in'
  }
  if (reading) {
    return 'reading'
  }
  return lastAttemptFailed(row) ? 'failed' : 'current'
}

/**
 * One provider's answer: the stored list, or the built-in one while none is stored or the provider
 * lists none for this sign-in.
 */
export function providerCatalog(
  provider: CatalogProvider,
  authentication: CatalogAuthentication,
  row: CatalogRow | undefined,
): AgentProviderCatalogDto {
  const stored = notListed(row) ? null : (row?.models ?? null)
  return {
    state: catalogState(row),
    read_underway: readUnderway(row),
    authentication,
    source: stored ? row!.source : null,
    read_in: stored ? row!.readIn : null,
    cli_version: stored ? row!.cliVersion : null,
    read_at: iso(row?.readAt ?? null),
    attempted_at: iso(row?.attemptedAt ?? null),
    failure: row && lastAttemptFailed(row) ? row.failure : null,
    builtin: stored === null,
    models: stored ?? [...BUILT_IN_MODEL_CATALOG[provider]],
  }
}

/** Each provider's list for its current authentication. */
export async function readModelCatalog(
  pool: Pool,
  config: ProcessingConfig,
): Promise<AgentModelCatalogDto> {
  // Lists are kept by credential version only where the worker reads them so.
  const [settings, scoped, versions] = await Promise.all([
    readAgentSettings(pool, config),
    readCatalogRows(pool, config),
    vmAgentProfile(config.profileId) ? vmCatalogRows(pool) : [],
  ])

  const forProvider = (provider: CatalogProvider) => {
    const authentication = settings.providers[provider].authentication
    // Only a list read where this profile reads serves it: a list an earlier profile stored on
    // another route belongs to another sign-in, and a mode with no route keeps the built-in list.
    const route = catalogRoute(config.profileId, authentication)
    const readIn = route === 'guest' ? 'vm' : route

    const same = (candidate: CatalogRow) =>
      candidate.provider === provider && candidate.authentication === authentication

    const scope = scoped.find(same)
    const version = versions.find(same)
    const row = version ? withDiscovery(version, scope) : scope
    if (!readIn || !row) {
      return providerCatalog(provider, authentication, undefined)
    }
    return providerCatalog(provider, authentication, routeView(row, readIn))
  }

  return { claude: forProvider('claude'), codex: forProvider('codex') }
}

/**
 * Requests a read of the provider's list for `authentication`, else its saved authentication.
 * `invalidate`, which the sign-in dialogs send once a change is confirmed, marks the stored list
 * stale in the same statement; a dialog names the sign-in method it changed, which may not be the
 * saved one, so switching back to it later never shows the old sign-in's list as current.
 */
export async function refreshModelCatalog(
  pool: Pool,
  config: ProcessingConfig,
  request: AgentModelCatalogRefreshDto,
): Promise<AgentModelCatalogRefreshReceiptDto> {
  const authentication =
    request.authentication ??
    (await readAgentSettings(pool, config)).providers[request.provider].authentication
  if (vmAgentProfile(config.profileId)) {
    const rows = await vmCatalogRows(pool)
    const current = rows.find(
      (row) => row.provider === request.provider && row.authentication === authentication,
    )
    if (current?.latestGeneration) {
      const key = { provider: request.provider, authentication }
      const scope = (await readCatalogRows(pool, config)).find(
        (row) => row.provider === key.provider && row.authentication === key.authentication,
      )
      // A sign-in change the guest has not confirmed: the worker asks it for its default, and
      // reads the list of whichever version that names. A retry goes the same way.
      if (request.invalidate === true || scope?.staleSignIn) {
        await requestCatalogRefresh(pool, config, key, request.invalidate === true)
        return { ...key, stale_sign_in: current.staleSignIn || current.models !== null }
      }
      await requestVersionRead(pool, { ...key, version_id: current.latestGeneration })
      return { ...key, stale_sign_in: current.staleSignIn }
    }
  }
  const stale = await requestCatalogRefresh(
    pool,
    config,
    { provider: request.provider, authentication },
    request.invalidate === true,
  )
  return { provider: request.provider, authentication, stale_sign_in: stale }
}
