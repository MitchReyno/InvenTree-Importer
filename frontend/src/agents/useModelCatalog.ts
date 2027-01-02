import { useEffect, useRef, useState } from 'react'
import { hashKey, useQuery, useQueryClient, type Query, type QueryKey } from '@tanstack/react-query'
import type {
  AgentModelCatalogDto,
  AgentModelCatalogRefreshDto,
  AgentModelCatalogRefreshReceiptDto,
  AgentProviderId,
  AgentSelectionDto,
} from '@invimport/contracts'
import { useServerScope } from '#/context'
import { serverQueryKey } from '#/queries/scope'
import type { Standing } from '#/queries/standing'
import { READ_NOT_STARTED, requestProblem } from '#/components/agents/credential-failure'
import { catalogBusy, catalogViews, listStanding } from './model-catalog'
import { useRefusals } from './useRefusals'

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

type Since = Record<AgentProviderId, number | null>

/**
 * The catalogue read, with when it started settling, if it is, for the read schedule, and since
 * when each provider's read has been seen running, for a first read that takes long.
 */
type CatalogRead = {
  catalog: AgentModelCatalogDto
  settlingSince: number | null
  readingSince: Since
}

function withSchedule(catalog: AgentModelCatalogDto, previous: CatalogRead | undefined) {
  const now = Date.now()

  const since = (provider: AgentProviderId) =>
    catalog[provider].read_underway ? (previous?.readingSince[provider] ?? now) : null

  const readingSince = { claude: since('claude'), codex: since('codex') }
  if (!catalogBusy(catalog)) {
    return { catalog, settlingSince: null, readingSince }
  }

  return { catalog, settlingSince: previous?.settlingSince ?? now, readingSince }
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

  // The save put another version in use: its list is being read, and the earlier one shows marked.
  return { ...catalog, [provider]: { ...listed, state, read_underway: true } }
}

type Authentication = AgentSelectionDto['authentication']

const NONE_ASKED: Record<AgentProviderId, boolean> = { claude: false, codex: false }
const NEVER: Since = { claude: null, codex: null }

/** The later of when a read was first seen running and when this browser last asked for one. */
function runningSince(seen: number | null, asked: number | null) {
  return seen === null ? null : Math.max(seen, asked ?? 0)
}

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

type CatalogOptions = {
  enabled?: boolean
  /** The saved sign-in methods, when the caller knows them: a list for another is read again. */
  authentication?: CatalogAuthentication
}

/**
 * Each provider's model list, shared by Settings › Agents and Processing. It is read each second
 * for 30 s while a read runs or the list is from an earlier sign-in, then every 30 s while that
 * lasts, and otherwise every minute and on focus while a page shows it; a hidden tab reads it
 * when it is shown again.
 */
export function useModelCatalog(
  client: ModelCatalogSource | undefined,
  { enabled = true, authentication }: CatalogOptions = {},
) {
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const queryKey = serverQueryKey(scope, 'model-catalog')
  const refusals = useRefusals<AgentProviderId>()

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
  const held = query.data?.catalog

  const otherSignIn = (provider: AgentProviderId) =>
    held !== undefined &&
    authentication !== undefined &&
    held[provider].authentication !== authentication[provider]

  const unmatched = enabled && (otherSignIn('claude') || otherSignIn('codex'))
  const keyHash = hashKey(queryKey)
  // A sign-in changed elsewhere: its list is read at once, not at the next poll.
  useEffect(() => {
    if (unmatched) {
      void queryClient.invalidateQueries({ queryKey: JSON.parse(keyHash) as QueryKey })
    }
  }, [unmatched, queryClient, keyHash])
  const [asked, setAsked] = useState(NONE_ASKED)
  // A read started over is given its own 10 s before it may be started over again.
  const [askedAt, setAskedAt] = useState(NEVER)
  const seen = query.data?.readingSince ?? NEVER
  const overdue = {
    claude: usePassed(runningSince(seen.claude, askedAt.claude), CATALOG_OVERDUE_MS),
    codex: usePassed(runningSince(seen.codex, askedAt.codex), CATALOG_OVERDUE_MS),
  }
  // Read in the handler, so a second press before the next render starts no second read.
  const asking = useRef(NONE_ASKED)

  function markAsked(provider: AgentProviderId, out: boolean) {
    asking.current = { ...asking.current, [provider]: out }
    setAsked(asking.current)
  }

  /**
   * Read again and Try again: asks for a read of the provider's list for its saved
   * sign-in method, then reads the list, which says it is reading. One at a time for a provider.
   */
  async function refresh(provider: AgentProviderId) {
    if (asking.current[provider]) {
      return
    }
    markAsked(provider, true)
    const refused = refusals.press(provider)
    try {
      await client?.refreshModelCatalog?.({ provider })
      // Only a read the server took starts the 10 s over.
      setAskedAt((at) => ({ ...at, [provider]: Date.now() }))
      // A read of the list sent before the request can't say the read it started.
      await queryClient.cancelQueries({ queryKey })
    } catch (error) {
      // The list's own schedule reads it again; the card keeps showing the last read.
      refused(requestProblem(READ_NOT_STARTED, error, 'model lists'))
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
    refusals.end(...providers)
    await queryClient.cancelQueries({ queryKey })
    queryClient.setQueryData<CatalogRead>(queryKey, (read) => {
      if (!read) {
        return read
      }
      const catalog = providers.reduce(
        (marked, provider) => markedStale(marked, provider, marked[provider].authentication),
        read.catalog,
      )

      return withSchedule(catalog, read)
    })
    void queryClient.invalidateQueries({ queryKey })
  }

  return {
    /** Each provider's list; one answered for another sign-in method than `authentication` waits. */
    viewsFor: (authentication?: CatalogAuthentication) =>
      catalogViews(query.data?.catalog, current, authentication, {
        asked,
        overdue,
        refused: {
          claude: refusals.said('claude'),
          codex: refusals.said('codex'),
        },
      }),
    /**
     * How the provider's list stands for the saved sign-in methods. Before the first answer there
     * is nothing to qualify, so it counts as current.
     */
    standingOf: (provider: AgentProviderId): Standing => {
      if (query.isPending && query.fetchStatus !== 'paused') {
        return 'current'
      }
      if (!current) {
        return 'unavailable'
      }

      return listStanding(catalogViews(held, true, authentication)[provider])
    },
    refresh,
    signInsSaved,
  }
}

export type ModelCatalogState = ReturnType<typeof useModelCatalog>
