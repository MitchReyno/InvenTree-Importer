import { useCallback, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { CatalogueModelDto } from '@invimport/contracts'
import { type PickerSearch } from '#/forms'
import { serverQueryKey } from '#/queries/scope'
import { useServerScope } from '#/context'
import { freshReads } from '#/queries/fresh-reads'
import { useReadStanding } from '#/queries/standing'
import { useRecoveryInterval } from '#/queries/useFreshRead'
import { CATALOGUE_CHECK_MS, type CatalogueCheck } from './check'
import type { CatalogueClient } from './types'

export type CatalogueStatus = 'idle' | 'loading' | 'ready' | 'unavailable'

function catalogueStatus(
  hasClient: boolean,
  fetchStatus: string,
  isFetching: boolean,
  isError: boolean,
  isSuccess: boolean,
): CatalogueStatus {
  if (!hasClient || fetchStatus === 'paused') {
    return 'unavailable'
  }
  if (isFetching) {
    return 'loading'
  }
  if (isError) {
    return 'unavailable'
  }
  if (isSuccess) {
    return 'ready'
  }
  return 'idle'
}

/**
 * Bounded candidate snapshot plus strict search for one model. Both are scoped to the actor,
 * target and context query key, so a scope change never reuses another target's records.
 * Candidates are requested only when an enabled menu opens; without a batch (Settings) it reads
 * the same catalogue through the batch-free routes.
 */
export function useCatalogue(
  client: CatalogueClient | undefined,
  batchId: string | null,
  model: CatalogueModelDto,
  enabled: boolean,
) {
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const queryKey = serverQueryKey(scope, 'catalogue-candidates', batchId ?? 'settings', model)
  const identityKey = JSON.stringify(queryKey)
  const [openDemand, setOpenDemand] = useState<{ key: string; count: number }>({
    key: '',
    count: 0,
  })
  const isOpen = openDemand.key === identityKey && openDemand.count > 0
  const queryEnabled = enabled && isOpen && client !== undefined
  const refetchInterval = useRecoveryInterval(queryKey, queryEnabled, CATALOGUE_CHECK_MS)
  const standing = useReadStanding(queryKey)
  const candidates = useQuery({
    queryKey,
    queryFn: freshReads(queryClient).track(queryKey, async () => {
      const result =
        batchId === null
          ? await client!.candidatesAll(model)
          : await client!.candidates(batchId, model)
      if (result.target_context_id !== scope.targetContextId || result.model !== model) {
        throw new Error('catalogue_scope_mismatch')
      }
      return result
    }),
    enabled: queryEnabled,
    staleTime: CATALOGUE_CHECK_MS,
    refetchInterval,
    retry: false,
  })
  const onMenuOpen = useCallback(() => {
    setOpenDemand((previous) => ({
      key: identityKey,
      count: previous.key === identityKey ? previous.count + 1 : 1,
    }))
  }, [identityKey])
  const onMenuClose = useCallback(() => {
    setOpenDemand((previous) => {
      if (previous.key !== identityKey || previous.count <= 0) {
        return previous
      }
      return { key: identityKey, count: previous.count - 1 }
    })
  }, [identityKey])
  const search = useCallback<PickerSearch>(
    async (query, signal) => {
      const result =
        batchId === null
          ? await client!.searchAll(model, query, signal)
          : await client!.search(batchId, model, query, signal)
      if (result.target_context_id !== scope.targetContextId || result.model !== model) {
        throw new Error('catalogue_scope_mismatch')
      }
      return {
        results: result.results,
        exact: result.exact_id.status === 'found' ? result.exact_id.record : null,
        ...(result.exact_id.status === 'not_found' ? { absent: query } : {}),
      }
    },
    [batchId, client, model, scope.targetContextId],
  )

  /** Drops the records loaded earlier, once a read has shown them out of date. */
  const forget = () => void queryClient.resetQueries({ queryKey, exact: true })

  // Only an open menu shows these records, and only it has them read again.
  const check: CatalogueCheck | undefined =
    queryEnabled && candidates.data
      ? {
          at: candidates.dataUpdatedAt,
          standing,
          // Read on each render: `useRecoveryInterval` renders again on a hint.
          hint: freshReads(queryClient).lastHint(queryKey),
        }
      : undefined

  return {
    candidates: candidates.data?.candidates ?? [],
    coverage: candidates.data?.coverage ?? null,
    status: catalogueStatus(
      client !== undefined,
      candidates.fetchStatus,
      candidates.isFetching,
      candidates.isError,
      candidates.isSuccess,
    ),
    /** When the open menu's records were last read; absent while it is closed or unread. */
    check,
    search,
    onMenuOpen,
    onMenuClose,
    forget,
  }
}
