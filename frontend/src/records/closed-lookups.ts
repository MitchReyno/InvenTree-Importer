import type { QueryClient } from '@tanstack/react-query'

import type { RecordExistingValuesDto } from '@invimport/contracts'

type KeptLookup = {
  record: RecordExistingValuesDto['records'][number]
  checkedAt: number
  targetContextId: string
}

type KeptLookups = ReadonlyMap<string, KeptLookup>

/** Each query client's lookup results as they stood when update-required latched. */
const kept = new WeakMap<QueryClient, KeptLookups>()

/** A kept result's key: its lookup's scope, batch and revision, and the record. */
export const keptLookupKey = (prefix: readonly unknown[], recordKey: string) =>
  `${JSON.stringify(prefix)}|${recordKey}`

/** Every cached lookup result, the newest read of each record winning. */
function lookupsIn(queryClient: QueryClient): KeptLookups {
  const found = new Map<string, KeptLookup>()
  for (const query of queryClient.getQueryCache().getAll()) {
    const data = query.state.data as RecordExistingValuesDto | undefined
    if (query.queryKey[5] !== 'records-existing-lookup' || !data) {
      continue
    }
    const prefix = query.queryKey.slice(0, -1)
    for (const record of data.records) {
      const key = keptLookupKey(prefix, record.key)
      if ((found.get(key)?.checkedAt ?? -1) < query.state.dataUpdatedAt) {
        found.set(key, {
          record,
          checkedAt: query.state.dataUpdatedAt,
          targetContextId: data.target_context_id,
        })
      }
    }
  }

  return found
}

/**
 * Keeps what every Records lookup had read, by scope, batch, revision and record, for the client's
 * life. Called when update-required latches, so a view mounted later, a reordered selection or
 * the cache's eviction loses nothing; later answers are refused at the query function.
 */
export function keepClosedLookups(queryClient: QueryClient) {
  if (!kept.has(queryClient)) {
    kept.set(queryClient, lookupsIn(queryClient))
  }
}

/** The results kept when the lookup closed; without a keeper, what the cache holds now. */
export function closedLookups(queryClient: QueryClient): KeptLookups {
  return kept.get(queryClient) ?? lookupsIn(queryClient)
}
