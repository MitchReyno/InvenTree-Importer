import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient, type Query } from '@tanstack/react-query'
import type {
  AgentModelCatalogDto,
  AgentModelCatalogRefreshDto,
  AgentModelCatalogRefreshReceiptDto,
  AgentProviderId,
  AgentSelectionDto,
} from '@invimport/contracts'
import { useServerScope } from '#/context'
import { serverQueryKey } from '#/queries/scope'
import { catalogBusy, catalogViews } from './model-catalog'

/** How often the list is read while a read runs or it is from an earlier sign-in, at first. */
export const CATALOG_SETTLING_POLL_MS = 1000
/** How long the list is read each second before it slows down. */
export const CATALOG_SETTLING_FOR_MS = 30_000
/** How often the list is read once a read has run that long. */
export const CATALOG_SLOW_POLL_MS = 30_000
/** How often an idle list is read while a page shows it, so a change elsewhere reaches it. */
export const CATALOG_IDLE_POLL_MS = 60_000
/** How long a first read runs before the list's help offers to start it over. */
export const CATALOG_OVERDUE_MS = 10_000

export type ModelCatalogSource = {
  modelCatalog: () => Promise<AgentModelCatalogDto>
  refreshModelCatalog?: (
    input: AgentModelCatalogRefreshDto,
  ) => Promise<AgentModelCatalogRefreshReceiptDto>
}

/** The catalogue read, with when it started settling, if it is, for the read schedule. */
type CatalogRead = { catalog: AgentModelCatalogDto; settlingSince: number | null }

function withSchedule(catalog: AgentModelCatalogDto, previous: CatalogRead | undefined) {
  if (!catalogBusy(catalog)) {
    return { catalog, settlingSince: null }
  }

  return { catalog, settlingSince: previous?.settlingSince ?? Date.now() }
}

function readInterval(query: Query<CatalogRead>) {
  const since = query.state.data?.settlingSince
  if (since === null || since === undefined) {
    return CATALOG_IDLE_POLL_MS
  }

  return Date.now() - since < CATALOG_SETTLING_FOR_MS
    ? CATALOG_SETTLING_POLL_MS
    : CATALOG_SLOW_POLL_MS
}

/**
 * The provider's list as from an earlier sign-in until a read under the new one lands, or as
 * reading when there was none to mark. Only a list for the sign-in method that changed is marked.
 */
function markedStale(
  catalog: AgentModelCatalogDto,
  provider: AgentProviderId,
  authentication: Authentication,
) {
  const listed = catalog[provider]
  if (listed.authentication !== authentication) {
    return catalog
  }
  const state = listed.builtin ? 'reading' : 'stale_sign_in'

  return { ...catalog, [provider]: { ...listed, state } }
}

type Authentication = AgentSelectionDto['authentication']

const NONE_ASKED: Record<AgentProviderId, boolean> = { claude: false, codex: false }

/** Whether `ms` have passed since `since`, kept current by a timer. */
function usePassed(since: number | null, ms: number) {
  const [passedFor, setPassedFor] = useState<number | null>(null)

  useEffect(() => {
    if (since === null) {
      return
    }
    const timer = setTimeout(() => setPassedFor(since), Math.max(0, since + ms - Date.now()))

    return () => clearTimeout(timer)
  }, [since, ms])

  return since !== null && passedFor === since
}

/** Each provider's current authentication, so a list read for another one is never trusted. */
export type CatalogAuthentication = Record<AgentProviderId, Authentication>

/**
 * Each provider's model list, shared by Settings › Agents and Processing. It is read each second
 * for 30 s while a read runs or the list is from an earlier sign-in, then every 30 s while that
 * lasts, and otherwise every minute and on focus while a page shows it; a hidden tab reads it
 * when it is shown again.
 */
export function useModelCatalog(
  client: ModelCatalogSource | undefined,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const queryKey = serverQueryKey(scope, 'model-catalog')

  /** A read of the list; one cancelled meanwhile is never used. */
  async function readCatalog({ signal }: { signal: AbortSignal }) {
    const catalog = await client!.modelCatalog()
    if (signal.aborted) {
      throw new Error('model_catalog_read_cancelled')
    }

    return withSchedule(catalog, queryClient.getQueryData<CatalogRead>(queryKey))
  }

  const query = useQuery({
    queryKey,
    queryFn: readCatalog,
    enabled: enabled && client !== undefined,
    refetchInterval: readInterval,
    // The app turns focus reads off; this list is read on focus so a change made elsewhere shows.
    refetchOnWindowFocus: true,
  })
  const current = query.status === 'success' && query.fetchStatus !== 'paused'
  // The settling clock covers both providers, so a first read that starts while the other
  // provider's list settles may be offered again early; starting it over is harmless.
  const overdue = usePassed(query.data?.settlingSince ?? null, CATALOG_OVERDUE_MS)
  const [asked, setAsked] = useState(NONE_ASKED)
  // Read in the handler, so a second press before the next render starts no second read.
  const asking = useRef(NONE_ASKED)

  function markAsked(provider: AgentProviderId, out: boolean) {
    asking.current = { ...asking.current, [provider]: out }
    setAsked(asking.current)
  }

  /**
   * Read again, Try again and Check again: asks for a read of the provider's list for its saved
   * sign-in method, then reads the list, which says it is reading. One at a time for a provider.
   */
  async function refresh(provider: AgentProviderId) {
    if (asking.current[provider]) {
      return
    }
    markAsked(provider, true)
    try {
      await client?.refreshModelCatalog?.({ provider })
    } catch {
      // The list's own schedule reads it again; the card keeps showing the last read.
    }
    try {
      await queryClient.invalidateQueries({ queryKey })
    } finally {
      markAsked(provider, false)
    }
  }

  /**
   * A settings save changed these providers' sign-ins. The server marks their lists with the
   * save; a read sent before it is dropped and the lists are marked here until the next one lands.
   */
  async function signInsSaved(providers: readonly AgentProviderId[]) {
    await queryClient.cancelQueries({ queryKey })
    queryClient.setQueryData<CatalogRead>(queryKey, (read) => {
      if (!read) {
        return read
      }
      const catalog = providers.reduce(
        (marked, provider) => markedStale(marked, provider, marked[provider].authentication),
        read.catalog,
      )

      return { catalog, settlingSince: read.settlingSince ?? Date.now() }
    })
    void queryClient.invalidateQueries({ queryKey })
  }

  return {
    /** Each provider's list; one answered for another sign-in method than `authentication` waits. */
    viewsFor: (authentication?: CatalogAuthentication) =>
      catalogViews(query.data?.catalog, current, authentication, { asked, overdue }),
    refresh,
    signInsSaved,
  }
}

export type ModelCatalogState = ReturnType<typeof useModelCatalog>
