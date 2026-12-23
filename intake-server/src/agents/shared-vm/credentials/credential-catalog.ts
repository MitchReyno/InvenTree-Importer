// Wires a credential process's versions into its model catalogue endpoint (`model-catalog.ts`).
import { anthropicModelPages } from '#/agents/model-catalog/readers.ts'
import { CatalogReadError, claudeApiModels } from '#/agents/model-catalog/normalise.ts'
import { safeGuestOutput } from '#/agents/guest-credential-output.ts'
import type { CodexAccount } from './codex-login.ts'
import type { VersionStore } from './credential-versions.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { serveModelCatalog, type GuestCatalogReader } from '#/agents/shared-vm/model-catalog.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import { log } from '#/events/log.ts'

/**
 * Claude's list from Anthropic's models endpoint, read with the named token version through the
 * Anthropic-only egress, which the container's `fetch` reaches through `NODE_USE_ENV_PROXY`. A
 * version never changes, so a read can't straddle two tokens. Every 401 or 403 is `signed_out`:
 * the CLI fallback for an OAuth refusal ships disabled (design decision 5).
 */
export function claudeCatalogReader(
  tokens: VersionStore,
  fetcher: typeof fetch = fetch,
): GuestCatalogReader {
  return {
    async read(signal, versionId) {
      let token: string | undefined
      try {
        token = await tokens.readSecret(versionId)
      } catch (error) {
        throw new CatalogReadError('unavailable', { cause: error })
      }
      if (!token) {
        throw new CatalogReadError('signed_out')
      }
      const pages = await anthropicModelPages({ oauthToken: token }, fetcher, signal)
      return { versionId, source: 'api', cliVersion: null, raw: guestClaudePages(pages, token) }
    },
  }
}

/**
 * Anthropic's models pages as they may leave the guest: cut down, accepted by the normaliser and
 * free of the credential they were read with. Anything else is refused as `malformed`.
 */
export function guestClaudePages(pages: unknown[], credential: string): unknown[] {
  const trimmed = pages.map(trimModelsPage)
  claudeApiModels(trimmed)
  if (!safeGuestOutput(trimmed, credential)) {
    throw new CatalogReadError('malformed')
  }
  return trimmed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A models page cut down to what the normaliser reads, so the answer fits the catalogue frame.
 * Anything not shaped as a page or an entry is passed on as it is, for the normaliser to refuse.
 */
export function trimModelsPage(page: unknown): unknown {
  if (!isRecord(page) || !Array.isArray(page.data)) {
    return page
  }
  return { data: page.data.map(trimModel) }
}

function trimModel(entry: unknown): unknown {
  if (!isRecord(entry)) {
    return entry
  }
  const trimmed: Record<string, unknown> = { id: entry.id, display_name: entry.display_name }
  if (isRecord(entry.capabilities)) {
    trimmed.capabilities = { effort: trimEffort(entry.capabilities.effort) }
  } else if (entry.capabilities !== undefined) {
    trimmed.capabilities = entry.capabilities
  }
  return trimmed
}

/** Match claudeApiEfforts: only supported level names survive; malformed levels still fail. */
function trimEffort(value: unknown): unknown {
  if (!isRecord(value)) {
    return value
  }
  if (value.supported !== true) {
    return { supported: false }
  }
  return Object.fromEntries([
    ['supported', true],
    ...Object.entries(value)
      .filter(
        ([name, level]) => name !== 'supported' && (!isRecord(level) || level.supported === true),
      )
      .map(([name, level]) => [name, isRecord(level) ? { supported: true } : level]),
  ])
}

/** Codex's list from app-server `model/list`, read with the named sign-in version. */
export function codexCatalogReader(account: CodexAccount): GuestCatalogReader {
  return {
    read: (signal, versionId) => account.readModels(signal, versionId),
  }
}

/**
 * Starts the catalogue endpoint with the guest pairing identity. A container provisioned without
 * that identity serves no catalogue endpoint; its list then reads as unavailable.
 */
export async function startCatalogService(
  provider: StatusProvider,
  reader: GuestCatalogReader,
  pairDirectory: string,
  socketPath: string,
) {
  let identity: Awaited<ReturnType<typeof pairing>>
  try {
    identity = await pairing(pairDirectory)
  } catch (error) {
    log.warn({ event: 'model_catalog_unavailable', error })
    return undefined
  }
  return serveModelCatalog({ provider, pairing: identity, socketPath, reader })
}
