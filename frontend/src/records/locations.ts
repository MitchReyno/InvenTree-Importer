import { worstStanding, type Standing } from '#/queries/standing'
import type { UseQueryResult } from '@tanstack/react-query'
import {
  defaultLocationDraft,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type RecordExistingValuesDto,
} from '@invimport/contracts'
import type { ExistingValuesState } from './useBatchRecords'

/** Why the batch's stock goes to a location: the batch default, lots that override it, or neither yet. */
export type LocationUse =
  | { kind: 'default' }
  | { kind: 'override'; lots: number }
  | { kind: 'decision' }
  /** The app proposes it for lots, each with its reason, until the operator confirms it. */
  | { kind: 'proposed'; reasons: string[] }

const DRAFT_PREFIX = 'location:draft:'

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/** The record key of the batch default location: an existing one, or the new one drafted for it. */
export function defaultLocationKey(batch: CaptureSnapshotDto): string | null {
  const fallback = batch.defaults.location
  if (fallback.mode === 'set') {
    return `location:${fallback.value.pk}`
  }
  const draft = defaultLocationDraft(batch)

  return draft ? `${DRAFT_PREFIX}${draft.draftId}` : null
}

export function locationUse(batch: CaptureSnapshotDto, record: BatchRecordDto): LocationUse {
  if (record.location_proposal) {
    return {
      kind: 'proposed',
      reasons: record.location_proposal.reasons.map((item) => item.reason),
    }
  }
  if (record.decision) {
    return { kind: 'decision' }
  }
  if (record.key === defaultLocationKey(batch)) {
    return { kind: 'default' }
  }

  return { kind: 'override', lots: record.lot_ids.length }
}

export function locationUseText(use: LocationUse) {
  if (use.kind === 'proposed') {
    return `proposed ${[...new Set(use.reasons)].join('; ')}`
  }
  if (use.kind === 'default') {
    return 'batch default'
  }
  if (use.kind === 'decision') {
    return 'needs a decision'
  }

  return `from ${plural(use.lots, 'lot override')}`
}

/** Each active lot becomes one stock item. */
export function stockCountText(record: BatchRecordDto) {
  return plural(record.lot_ids.length, 'stock item')
}

/** Where the existing-values read stands, for values only it can give. */
export type ExistingRead = {
  data: RecordExistingValuesDto | undefined
  /** The read failed or is paused, so values it would give are unavailable rather than unknown. */
  failed: boolean
  /** The read is in flight with nothing to show yet. */
  pending: boolean
  /** Per-key failures from partial chunked lookups. */
  failedKeys?: ReadonlySet<string>
  /** Per-key pending status from sequential chunked lookups. */
  pendingKeys?: ReadonlySet<string>
  /** Set once the page needs reloading: each kept value's read time, by record key. */
  closed?: { checkedAt: ReadonlyMap<string, number> }
}

/** The existing-values query as an `ExistingRead`; without one, nothing is read. */
export function existingRead(
  query: ExistingValuesState | UseQueryResult<RecordExistingValuesDto> | undefined,
): ExistingRead {
  if (!query) {
    return { data: undefined, failed: false, pending: false }
  }

  return {
    data: query.data,
    failed: query.isError || query.fetchStatus === 'paused',
    pending: query.isPending && query.fetchStatus === 'fetching',
    failedKeys: 'failedKeys' in query ? query.failedKeys : undefined,
    pendingKeys: 'pendingKeys' in query ? query.pendingKeys : undefined,
    closed: 'closed' in query ? query.closed : undefined,
  }
}

/** How the values looked up for the locations shown stand together. */
export function checksStanding(
  query: ExistingValuesState | UseQueryResult<RecordExistingValuesDto> | undefined,
): Standing {
  const checks = query && 'checks' in query ? query.checks : undefined

  return worstStanding([...(checks?.values() ?? [])].map(({ standing }) => standing))
}

export type LocationPath =
  /** `checkedAt` is set once the page needs reloading: the path is as InvenTree gave it then. */
  | { kind: 'known'; path: string; checkedAt?: number }
  | { kind: 'reading' }
  /** `checkedAt` is set once the page needs reloading: InvenTree couldn't be read then. */
  | { kind: 'unavailable'; checkedAt?: number }
  /** Not read before the page needed reloading, so it can't be read until then. */
  | { kind: 'closed' }
  /** `checkedAt` is set once the page needs reloading: InvenTree gave no path then. */
  | { kind: 'unknown'; checkedAt?: number }

/** InvenTree's path for a location it holds, as the existing-values read gives it. */
function readPath(key: string, read: ExistingRead): LocationPath {
  const entry = read.data?.records.find((item) => item.key === key)
  const checkedAt = entry ? read.closed?.checkedAt.get(key) : undefined
  const at = checkedAt === undefined ? {} : { checkedAt }
  if (entry?.status === 'found') {
    const path = entry.fields.find((field) => field.name === 'path')?.value

    return path ? { kind: 'known', path, ...at } : { kind: 'unknown', ...at }
  }
  if (entry?.status === 'not_found') {
    return { kind: 'unknown', ...at }
  }
  if (!entry && read.closed) {
    return { kind: 'closed' }
  }
  if (entry?.status === 'unavailable') {
    return { kind: 'unavailable', ...at }
  }
  if (!entry && (read.failed || read.failedKeys?.has(key))) {
    return { kind: 'unavailable' }
  }
  if (!entry && (read.pending || read.pendingKeys?.has(key))) {
    return { kind: 'reading' }
  }

  return { kind: 'unknown' }
}

/**
 * The location's path: InvenTree's own for an existing location, or, for the new location drafted
 * as the batch default, its parent's InvenTree path and its name. A parent that is invalid, or
 * whose path the read doesn't give, leaves the path unknown.
 */
export function locationPath(
  batch: CaptureSnapshotDto,
  record: BatchRecordDto,
  read: ExistingRead,
): LocationPath {
  if (record.mapped) {
    return readPath(record.key, read)
  }
  if (!record.key.startsWith(DRAFT_PREFIX) || record.decision) {
    return { kind: 'unknown' }
  }
  const draft = defaultLocationDraft(batch)
  if (!draft || `${DRAFT_PREFIX}${draft.draftId}` !== record.key || !draft.parentValid) {
    return { kind: 'unknown' }
  }
  const parent = draft.value.parent
  if (!parent) {
    return { kind: 'known', path: draft.value.name }
  }
  const parentPath = readPath(`location:${parent.pk}`, read)

  // A path built on its parent's carries the parent's read time.
  return parentPath.kind === 'known'
    ? { ...parentPath, path: `${parentPath.path} › ${draft.value.name}` }
    : parentPath
}

const UNAVAILABLE = 'Path unavailable: InvenTree couldn’t be read'

/** A path that has been read, or can't be; a path still being read shows as a skeleton. */
export type SettledLocationPath = Exclude<LocationPath, { kind: 'reading' }>

/** The path in words. */
export function locationPathText(path: SettledLocationPath): string {
  if (path.kind === 'closed') {
    return 'Path not read: reload the page to read InvenTree again'
  }
  const text =
    path.kind === 'known' ? path.path : path.kind === 'unavailable' ? UNAVAILABLE : 'Not known'
  if (path.checkedAt === undefined) {
    return text
  }
  const at = new Date(path.checkedAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })

  return `${text} (last checked at ${at}; reload the page to read InvenTree again)`
}

/**
 * A lot's stock quantity in words, from the projection's stock item record, as approval reads it:
 * an Examine estimate stays an estimate, and a missing count says it needs a decision.
 */
export function stockQuantityText(records: readonly BatchRecordDto[] | undefined, lotId: string) {
  const stock = records?.find((record) => record.key === `stock_item:${lotId}`)
  const quantity = stock?.fields.find((field) => field.name === 'quantity')
  if (!stock || !quantity) {
    return 'Not known'
  }
  if (quantity.value === null) {
    return stock.decision ? 'Quantity needs a decision' : 'Not known'
  }
  if (quantity.origin.kind === 'estimate') {
    const { used } = quantity.origin
    const standing =
      used === 'accepted' ? '' : used === 'provisional' ? ', unconfirmed' : ', not yet accepted'
    return `About ${quantity.value} pcs · Examine’s estimate${standing}`
  }

  return `${quantity.value} pcs`
}
