import { useCallback, useMemo, useRef, useState } from 'react'
import { useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  MAX_EXISTING_RECORDS,
  defaultLocationDraft,
  type BatchRecordDto,
  type BatchRecordsDto,
  type CaptureSnapshotDto,
  type RecordExistingLookupRequestDto,
  type RecordExistingValuesDto,
  type RecordTypeDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { useFreshRead } from '#/queries/useFreshRead'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import { useServerScope, useWriteGate, useWritesBlocked } from '#/context'
import { WritesBlocked } from '#/lifecycle/write-gate'
import { parameterMatrix } from './parameter-matrix'

const EXISTING_STALE_MS = 60_000
const DRAFT_LOCATION_PREFIX = 'location:draft:'

export type RecordsClient = {
  read: (batchId: string) => Promise<BatchRecordsDto>
  /** Legacy batch-wide read; retained for callers/mocks without targeted lookup. */
  existing?: (batchId: string) => Promise<RecordExistingValuesDto>
  /** Targeted current values for requested mapped record keys at a known revision. */
  existingLookup?: (
    batchId: string,
    body: RecordExistingLookupRequestDto,
  ) => Promise<RecordExistingValuesDto>
}

export type ExistingValuesState = {
  data: RecordExistingValuesDto | undefined
  isPending: boolean
  isFetching: boolean
  isError: boolean
  fetchStatus: 'fetching' | 'paused' | 'idle'
  /** Keys whose chunk failed or is paused, kept distinct from omitted records and healthy siblings. */
  failedKeys: ReadonlySet<string>
  /** Keys whose chunk is pending or queued behind an earlier sequential chunk. */
  pendingKeys: ReadonlySet<string>
  /**
   * Set once the page needs reloading: no lookup is sent, and each record shown is as its own
   * chunk last read it, at the time (epoch ms) kept here by record key.
   */
  closed?: { checkedAt: ReadonlyMap<string, number> }
  refetch: () => Promise<unknown>
}

function recordDemandKeys(batch: CaptureSnapshotDto, record: BatchRecordDto): string[] {
  if (record.mapped) {
    return [record.key]
  }
  if (
    record.type === 'location' &&
    record.key.startsWith(DRAFT_LOCATION_PREFIX) &&
    !record.decision
  ) {
    const draft = defaultLocationDraft(batch)
    if (
      draft &&
      `${DRAFT_LOCATION_PREFIX}${draft.draftId}` === record.key &&
      draft.parentValid &&
      draft.value.parent
    ) {
      return [`location:${draft.value.parent.pk}`]
    }
  }
  return []
}

/**
 * Derives the deduplicated, deterministically ordered mapped record keys needed by the current
 * Records view, placing selected detail dependencies first.
 */
export function deriveExistingKeys(
  batch: CaptureSnapshotDto,
  type: RecordTypeDto,
  shown: readonly BatchRecordDto[],
  selected: BatchRecordDto | null,
): string[] {
  const ordered: string[] = []
  const seen = new Set<string>()

  function add(record: BatchRecordDto) {
    for (const key of recordDemandKeys(batch, record)) {
      if (!seen.has(key)) {
        seen.add(key)
        ordered.push(key)
      }
    }
  }

  if (selected) {
    add(selected)
  }
  if (type === 'location') {
    for (const record of shown) {
      add(record)
    }
  }
  return ordered
}

/**
 * Whether the displayed Records surface could offer an actionable Ask control. Ordinary lists
 * without a relevant selection or parameter conflict, and archived batches, need no Processing read.
 */
export function needsAskSessions(
  batch: CaptureSnapshotDto,
  records: readonly BatchRecordDto[] | undefined,
  type: RecordTypeDto,
  selected: BatchRecordDto | null,
): boolean {
  if (batch.archived || !records) {
    return false
  }
  if (selected) {
    if (selected.type === 'location' && selected.lot_ids.length > 0) {
      return true
    }
    const hasOwners = selected.part_ids.length > 0 || selected.lot_ids.length > 0
    if (
      hasOwners &&
      selected.fields.some((field) => field.name !== 'description' && field.origin.kind === 'step')
    ) {
      return true
    }
  }
  if (type === 'parameter') {
    const groups = parameterMatrix(batch, [...records])
    return groups.some((group) =>
      group.rows.some((row) =>
        group.templates.some((template) => row.cells[template.pk]?.conflict !== undefined),
      ),
    )
  }
  return false
}

function chunkKeys(keys: readonly string[], size: number): string[][] {
  const chunks: string[][] = []
  for (let index = 0; index < keys.length; index += size) {
    chunks.push(keys.slice(index, index + size))
  }
  return chunks
}

function existingChunkQueryKey(
  scope: ServerScope,
  batchId: string,
  revision: string,
  chunk: readonly string[],
) {
  return serverQueryKey(scope, 'records-existing-lookup', batchId, revision, chunk.join('\0'))
}

type KeptLookup = {
  record: RecordExistingValuesDto['records'][number]
  checkedAt: number
  targetContextId: string
}

/** Each query client's lookup results as they stood when the lookup closed, for the page's life. */
const closedLookups = new WeakMap<QueryClient, Map<string, KeptLookup>>()

const keptLookupKey = (prefix: readonly unknown[], recordKey: string) =>
  `${JSON.stringify(prefix)}|${recordKey}`

/**
 * What every lookup had read when update-required closed it, by scope, batch, revision and record,
 * so a reordered or reopened view still finds a value read in another chunk, and nothing expires.
 * Later answers are refused at the query function, so the cache holds no newer value to miss.
 */
function keptLookups(queryClient: QueryClient) {
  let kept = closedLookups.get(queryClient)
  if (kept) {
    return kept
  }
  kept = new Map()
  for (const query of queryClient.getQueryCache().getAll()) {
    const data = query.state.data as RecordExistingValuesDto | undefined
    if (query.queryKey[5] !== 'records-existing-lookup' || !data) {
      continue
    }
    const prefix = query.queryKey.slice(0, -1)
    for (const record of data.records) {
      const key = keptLookupKey(prefix, record.key)
      if ((kept.get(key)?.checkedAt ?? -1) < query.state.dataUpdatedAt) {
        kept.set(key, {
          record,
          checkedAt: query.state.dataUpdatedAt,
          targetContextId: data.target_context_id,
        })
      }
    }
  }
  closedLookups.set(queryClient, kept)

  return kept
}

function isRevisionConflict(error: unknown): boolean {
  return (
    error instanceof IntakeRequestError &&
    (error.status === 409 || error.code === 'revision_conflict')
  )
}

/**
 * Records at the batch revision; an accepted edit moves the revision, so the read is fresh. The
 * previous revision's records stand in until the new revision's read arrives.
 */
export function useBatchRecords(
  client: RecordsClient | undefined,
  batchId: string,
  revision: string | undefined,
) {
  const scope = useServerScope()
  return useFreshRead({
    queryKey: serverQueryKey(scope, 'records', batchId, revision ?? 'unknown'),
    queryFn: () => client!.read(batchId),
    enabled: client !== undefined && revision !== undefined,
    keepPrevious: true,
  })
}

/**
 * Reads current target values only for the requested mapped record keys. Uses bounded sequential
 * POST lookups when available, and falls back to the legacy GET for older clients.
 */
export function useExistingValues(
  client: RecordsClient | undefined,
  batchId: string,
  revision: string | undefined,
  keys: readonly string[],
  onRevisionConflict?: () => void,
): ExistingValuesState {
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const useLookup = client?.existingLookup !== undefined
  const revisionScopeKey = `${scope.origin}|${scope.actorId}|${scope.targetId}|${scope.targetContextId}|${batchId}|${revision ?? 'unknown'}`
  const currentScopeRef = useRef(revisionScopeKey)
  currentScopeRef.current = revisionScopeKey
  const [staleRevisionKey, setStaleRevisionKey] = useState<string | null>(null)
  const isRevisionStale = staleRevisionKey === revisionScopeKey
  const conflictCallback = useRef(onRevisionConflict)
  conflictCallback.current = onRevisionConflict
  const gate = useWriteGate()
  const lookupClosed = useWritesBlocked() === 'update_required'

  const chunks = useMemo(
    () => (useLookup ? chunkKeys(keys, MAX_EXISTING_RECORDS) : []),
    [keys, useLookup],
  )
  const baseLookupEnabled =
    useLookup && !lookupClosed && !isRevisionStale && revision !== undefined && chunks.length > 0

  let settledPrefix = 0
  if (baseLookupEnabled && revision !== undefined) {
    const now = Date.now()
    while (settledPrefix < chunks.length) {
      const state = queryClient.getQueryState(
        existingChunkQueryKey(scope, batchId, revision, chunks[settledPrefix]),
      )
      const freshSuccess =
        state?.status === 'success' &&
        !state.isInvalidated &&
        state.fetchStatus !== 'fetching' &&
        now - state.dataUpdatedAt < EXISTING_STALE_MS
      const errored = state?.status === 'error'
      if (freshSuccess || errored) {
        settledPrefix += 1
      } else {
        break
      }
    }
  }

  const chunkQueries = useQueries({
    queries: chunks.map((chunk, index) => ({
      queryKey: existingChunkQueryKey(scope, batchId, revision ?? 'unknown', chunk),
      queryFn: async () => {
        // An answer landing after update-required is refused, so the cache keeps what was read
        // before it, with its time, and no conflict recovery reloads Records under unsaved work.
        const closedNow = () => gate?.blocked() === 'update_required'

        let found: RecordExistingValuesDto
        try {
          found = await client!.existingLookup!(batchId, {
            revision: revision!,
            keys: chunk,
          })
        } catch (error) {
          if (closedNow()) {
            throw new WritesBlocked('update_required')
          }
          if (isRevisionConflict(error) && currentScopeRef.current === revisionScopeKey) {
            setStaleRevisionKey(revisionScopeKey)
            void queryClient.invalidateQueries({
              queryKey: serverQueryKey(scope, 'records', batchId),
            })
            conflictCallback.current?.()
          }
          throw error
        }
        if (closedNow()) {
          throw new WritesBlocked('update_required')
        }

        return found
      },
      enabled: baseLookupEnabled && index <= settledPrefix,
      staleTime: EXISTING_STALE_MS,
      retry: false,
    })),
  })

  const legacyQuery = useQuery({
    queryKey: serverQueryKey(scope, 'records-existing', batchId, revision ?? 'unknown'),
    queryFn: () => client!.existing!(batchId),
    enabled:
      !useLookup && keys.length > 0 && client?.existing !== undefined && revision !== undefined,
    staleTime: EXISTING_STALE_MS,
    retry: false,
  })

  const refetchChunks = useCallback(async () => {
    const failed = chunkQueries.filter((query) => query.isError)
    const targets = failed.length > 0 ? failed : chunkQueries
    for (const query of targets) {
      await query.refetch()
    }
  }, [chunkQueries])

  if (!useLookup) {
    const failed = legacyQuery.isError || legacyQuery.fetchStatus === 'paused'
    const pending = legacyQuery.isPending && legacyQuery.fetchStatus === 'fetching'
    return {
      data: legacyQuery.data,
      isPending: legacyQuery.isPending,
      isFetching: legacyQuery.isFetching,
      isError: legacyQuery.isError,
      fetchStatus: legacyQuery.fetchStatus,
      failedKeys: failed ? new Set(keys) : new Set(),
      pendingKeys: pending ? new Set(keys) : new Set(),
      refetch: () => legacyQuery.refetch(),
    }
  }

  if (lookupClosed) {
    const kept = keptLookups(queryClient)
    const prefix = serverQueryKey(scope, 'records-existing-lookup', batchId, revision ?? 'unknown')
    const records: RecordExistingValuesDto['records'] = []
    const checkedAt = new Map<string, number>()
    let targetContextId: string | undefined
    for (const key of new Set(keys)) {
      const entry = kept.get(keptLookupKey(prefix, key))
      if (entry) {
        records.push(entry.record)
        checkedAt.set(key, entry.checkedAt)
        targetContextId ??= entry.targetContextId
      }
    }

    return {
      data: targetContextId
        ? { target_context_id: targetContextId, records, truncated: false }
        : undefined,
      isPending: false,
      isFetching: false,
      isError: false,
      fetchStatus: 'idle',
      failedKeys: new Set(),
      pendingKeys: new Set(),
      closed: { checkedAt },
      refetch: async () => undefined,
    }
  }

  if (chunks.length === 0) {
    return {
      data: undefined,
      isPending: false,
      isFetching: false,
      isError: false,
      fetchStatus: 'idle',
      failedKeys: new Set(),
      pendingKeys: new Set(),
      refetch: async () => undefined,
    }
  }

  if (isRevisionStale) {
    return {
      data: undefined,
      isPending: true,
      isFetching: false,
      isError: false,
      fetchStatus: 'idle',
      failedKeys: new Set(),
      pendingKeys: new Set(keys),
      refetch: async () => undefined,
    }
  }

  const mergedRecords: RecordExistingValuesDto['records'] = []
  const seenRecords = new Set<string>()
  const failedKeys = new Set<string>()
  const pendingKeys = new Set<string>()
  let targetContextId: string | undefined
  let anyFetching = false
  let anyPaused = false
  let anyError = false
  let anySuccess = false

  for (let index = 0; index < chunkQueries.length; index += 1) {
    const query = chunkQueries[index]
    const chunk = chunks[index]
    if (query.isFetching) {
      anyFetching = true
    }
    if (query.fetchStatus === 'paused') {
      anyPaused = true
    }
    if (query.isError || query.fetchStatus === 'paused') {
      anyError = true
      for (const key of chunk) {
        failedKeys.add(key)
      }
    } else if (query.data) {
      anySuccess = true
      targetContextId ??= query.data.target_context_id
      for (const record of query.data.records) {
        if (!seenRecords.has(record.key)) {
          seenRecords.add(record.key)
          mergedRecords.push(record)
        }
      }
    } else if (baseLookupEnabled) {
      for (const key of chunk) {
        pendingKeys.add(key)
      }
    }
  }

  const data: RecordExistingValuesDto | undefined =
    anySuccess && targetContextId
      ? {
          target_context_id: targetContextId,
          records: mergedRecords,
          truncated: false,
        }
      : undefined

  return {
    data,
    isPending: !anySuccess && !anyError && pendingKeys.size > 0,
    isFetching: anyFetching,
    isError: anyError && !anySuccess,
    fetchStatus: anyPaused ? 'paused' : anyFetching ? 'fetching' : 'idle',
    failedKeys,
    pendingKeys,
    refetch: refetchChunks,
  }
}
