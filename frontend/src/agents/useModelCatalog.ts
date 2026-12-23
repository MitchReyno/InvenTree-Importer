import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient, type Query } from '@tanstack/react-query'
import type {
  AgentModelCatalogDto,
  AgentModelCatalogRefreshDto,
  AgentModelCatalogRefreshReceiptDto,
  AgentProviderCatalogDto,
  AgentProviderId,
  AgentSelectionDto,
} from '@invimport/contracts'
import { useServerScope } from '#/context'
import { serverQueryKey } from '#/queries/scope'
import { READ_NOT_STARTED, requestProblem } from '#/components/agents/credential-failure'
import { catalogBusy, catalogViews, readUnderway } from './model-catalog'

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
    readUnderway(catalog[provider]) ? (previous?.readingSince[provider] ?? now) : null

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

/** A read that didn't start: why, and the list as it stood once refused, if it could be read. */
type RefusedRead = { text: string; listed: AgentProviderCatalogDto | undefined }

type RefusedReads = Record<AgentProviderId, RefusedRead | null>

const NONE_REFUSED: RefusedReads = { claude: null, codex: null }

/** Whether a read runs now that didn't before; one that already ran may be the one started over. */
function readStarted(before: AgentProviderCatalogDto | undefined, now: AgentProviderCatalogDto) {
  return readUnderway(now) && !(before && readUnderway(before))
}

/** The refusal while it still stands: no read has started or landed since. */
function stillRefused(refused: RefusedRead | null, listed: AgentProviderCatalogDto) {
  if (!refused) {
    return null
  }
  const before = refused.listed
  if (readStarted(before, listed)) {
    return null
  }
  // Nothing was listed when it was refused, so a later read is told from this list.
  if (!before) {
    return { ...refused, listed }
  }
  // A read that failed moves only `attempted_at`. Signed out, that is no read's time: the server
  // moves it each time it looks at the sign-in.
  const attempted = listed.failure !== 'signed_out' && before.attempted_at !== listed.attempted_at
  const landed = attempted || before.read_at !== listed.read_at || before.state !== listed.state

  return landed ? null : refused
}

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

  // Kept with the scope, so a read refused while the page is closed is still said. Its own key: a
  // reread of the list must not touch it.
  const refusedKey = serverQueryKey(scope, 'model-catalog-refused')
  const refused = useQuery({
    queryKey: refusedKey,
    queryFn: () => NONE_REFUSED,
    enabled: false,
    initialData: NONE_REFUSED,
    staleTime: Infinity,
    gcTime: Infinity,
  }).data

  function setRefused(update: (held: RefusedReads) => RefusedReads) {
    queryClient.setQueryData<RefusedReads>(refusedKey, (held = NONE_REFUSED) => update(held))
  }

  /** A read of the list; one cancelled meanwhile is never used. */
  async function readCatalog({ signal }: { signal: AbortSignal }) {
    const catalog = await client!.modelCatalog()
    if (signal.aborted) {
      throw new Error('model_catalog_read_cancelled')
    }
    setRefused((held) => ({
      claude: stillRefused(held.claude, catalog.claude),
      codex: stillRefused(held.codex, catalog.codex),
    }))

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
    setRefused((held) => ({ ...held, [provider]: null }))

    const listedNow = () => queryClient.getQueryData<CatalogRead>(queryKey)?.catalog[provider]

    const before = listedNow()
    let problem: string | null = null
    try {
      await client?.refreshModelCatalog?.({ provider })
      // Only a read the server took starts the 10 s over.
      setAskedAt((at) => ({ ...at, [provider]: Date.now() }))
      // A read of the list sent before the request can't say the read it started.
      await queryClient.cancelQueries({ queryKey })
    } catch (error) {
      // The list's own schedule reads it again; the card keeps showing the last read.
      problem = requestProblem(READ_NOT_STARTED, error, 'model lists')
    }
    try {
      await queryClient.invalidateQueries({ queryKey })
    } finally {
      const listed = listedNow()
      // A read that started anyway, such as one whose acknowledgement was lost, has no refusal.
      if (problem !== null && !(listed && readStarted(before, listed))) {
        const text = problem
        setRefused((held) => ({ ...held, [provider]: { text, listed } }))
      }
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
          claude: refused.claude?.text ?? null,
          codex: refused.codex?.text ?? null,
        },
      }),
    refresh,
    signInsSaved,
  }
}

export type ModelCatalogState = ReturnType<typeof useModelCatalog>
