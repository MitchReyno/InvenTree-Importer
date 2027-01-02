import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useServerScope } from '#/context'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import { useRecoveryInterval } from '#/queries/useFreshRead'
import { CATALOGUE_CHECK_MS } from './check'
import type { CatalogueClient } from './types'

/**
 * The templates InvenTree maps to a category, read while `wanted`. `mappings` is null until they
 * are, and `unavailable` says InvenTree couldn't be asked.
 */
export function useCategoryMappings(
  client: CatalogueClient | undefined,
  batchId: string,
  category: string,
  wanted: boolean,
) {
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const queryKey = serverQueryKey(scope, 'category-mappings', batchId, category)
  const enabled = wanted && client !== undefined
  const refetchInterval = useRecoveryInterval(queryKey, enabled, CATALOGUE_CHECK_MS)
  const query = useQuery({
    queryKey,
    queryFn: freshReads(queryClient).track(queryKey, async () => {
      const answer = await client!.categoryMappings(batchId, category)
      if (answer.target_context_id !== scope.targetContextId || answer.category_pk !== category) {
        throw new Error('catalogue_scope_mismatch')
      }
      return answer.mappings
    }),
    enabled,
    staleTime: CATALOGUE_CHECK_MS,
    refetchInterval,
    retry: false,
  })

  return {
    mappings: query.data ?? null,
    // TODO(#1967): false while a failed read is tried again, so the message flickers.
    unavailable: wanted && (!client || query.isError || query.fetchStatus === 'paused'),
    /** Drops what was read, once a pick has shown it out of date. */
    forget: () => void queryClient.resetQueries({ queryKey, exact: true }),
  }
}
