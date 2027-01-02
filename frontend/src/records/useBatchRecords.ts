import { useCallback, useMemo, useRef, useState } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import {
  MAX_EXISTING_RECORDS,
  defaultLocationDraft,
  type BatchRecordDto,
  type BatchRecordsDto,
  type CaptureSnapshotDto,
  type ExistingPartHoldingsDto,
  type LotBoughtAsDto,
  type RecordExistingLookupRequestDto,
  type RecordExistingValuesDto,
  type RecordTypeDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { FAILED_READ_RECOVERY_MS, recoveryInterval, useFreshRead } from '#/queries/useFreshRead'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import { useRetainedPollInterval, useServerScope, useWriteGate, useWritesBlocked } from '#/context'
import { WritesBlocked } from '#/lifecycle/write-gate'
import { CATALOGUE_CHECK_MS, type CatalogueCheck } from '#/catalogue/check'
import { freshReads } from '#/queries/fresh-reads'
import { useReadStandings } from '#/queries/standing'
import { closedLookups, keptLookupKey } from './closed-lookups'
import { parameterMatrix } from './parameter-matrix'

const DRAFT_LOCATION_PREFIX = 'location:draft:'

export type RecordsClient = {
  read: (batchId: string) => Promise<BatchRecordsDto>
  /** Targeted current values for requested mapped record keys at a known revision. */
  existingLookup?: (
    batchId: string,
    body: RecordExistingLookupRequestDto,
  ) => Promise<RecordExistingValuesDto>
  /** What one existing Part of the batch holds in InvenTree that a change could touch. */
  existingPart?: (batchId: string, partPk: string) => Promise<ExistingPartHoldingsDto>
  /** Which supplier part a lot on the batch's order goes on it as, and those it could. */
  boughtAs?: (batchId: string, lotId: string) => Promise<LotBoughtAsDto>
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
  /** When each record shown was last read, and how its chunk's read stands, by record key. */
  checks?: ReadonlyMap<string, CatalogueCheck>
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

/** A lookup answers for a record InvenTree couldn't be read for, which is retried as a failure is. */
const holdsUnread = (lookup: RecordExistingValuesDto | undefined) =>
  lookup?.records.some(({ status }) => status === 'unavailable') === true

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
  const pollInterval = useRetainedPollInterval()
  return useFreshRead({
    queryKey: serverQueryKey(scope, 'records', batchId, revision ?? 'unknown'),
    queryFn: () => client!.read(batchId),
    enabled: client !== undefined && revision !== undefined,
    refetchInterval: pollInterval,
    keepPrevious: true,
  })
}

/**
 * Reads current target values only for the requested mapped record keys, in bounded sequential
 * lookups. A client without a lookup reads nothing.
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
      const age = now - (state?.dataUpdatedAt ?? 0)
      const freshSuccess =
        state?.status === 'success' &&
        !state.isInvalidated &&
        state.fetchStatus !== 'fetching' &&
        age < CATALOGUE_CHECK_MS
      // One being read again still counts, or the chunks after it would lose their own timers. One
      // left longer, as on a return to the page, is read before them.
      const rereading =
        state?.status === 'success' &&
        state.fetchStatus === 'fetching' &&
        age < 2 * CATALOGUE_CHECK_MS
      const errored = state?.status === 'error'
      if (freshSuccess || rereading || errored) {
        settledPrefix += 1
      } else {
        break
      }
    }
  }

  const chunkQueryKeys = chunks.map((chunk) =>
    existingChunkQueryKey(scope, batchId, revision ?? 'unknown', chunk),
  )
  // Renders again on a live hint or an expired read, so a chunk that failed starts retrying.
  const chunkStandings = useReadStandings(chunkQueryKeys)
  const chunkQueries = useQueries({
    queries: chunks.map((chunk, index) => ({
      queryKey: chunkQueryKeys[index],
      queryFn: freshReads(queryClient).track(chunkQueryKeys[index], async () => {
        // An answer landing after update-required is refused, so the cache keeps what was read
        // before it, with its time, and no conflict recovery reloads Records under unsaved work.
        const closedNow = () => gate?.blocked() === 'update_required'

        let found: RecordExistingValuesDto
        try {
          // TODO(#1502): a save can move the revision before this is answered, which is then a 409.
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
      }),
      enabled: baseLookupEnabled && index <= settledPrefix,
      refetchInterval: recoveryInterval(
        queryClient,
        chunkQueryKeys[index],
        baseLookupEnabled && index <= settledPrefix,
        holdsUnread(queryClient.getQueryData(chunkQueryKeys[index]))
          ? FAILED_READ_RECOVERY_MS
          : CATALOGUE_CHECK_MS,
      ),
      staleTime: CATALOGUE_CHECK_MS,
      retry: false,
    })),
  })

  const refetchChunks = useCallback(async () => {
    const failed = chunkQueries.filter((query) => query.isError)
    const targets = failed.length > 0 ? failed : chunkQueries
    for (const query of targets) {
      await query.refetch()
    }
  }, [chunkQueries])

  if (lookupClosed) {
    const kept = closedLookups(queryClient)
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
  const checks = new Map<string, CatalogueCheck>()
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
          checks.set(record.key, {
            at: query.dataUpdatedAt,
            standing: record.status === 'unavailable' ? 'unavailable' : chunkStandings[index],
          })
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
    checks,
    refetch: refetchChunks,
  }
}
