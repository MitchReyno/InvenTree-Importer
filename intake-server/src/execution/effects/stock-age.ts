import type { TargetRecord } from './deleted-records.ts'

const MINUTE = 60_000
/** Zones run from UTC-12 to UTC+14, so a local time read as UTC is at most 12 hours early. */
const FURTHEST_WEST = 12 * 60 * MINUTE
/** How far this server's clock and InvenTree's may differ. */
const CLOCK_DRIFT = 5 * MINUTE

/**
 * The latest moment an item can have been created, or null when its time can't be read. InvenTree
 * 1.5.0 answers `%Y-%m-%d %H:%M` in its own zone and never names the zone (InvenTree/settings.py:514,
 * 735).
 */
function latestCreation(created: unknown) {
  if (typeof created !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(created)) {
    return null
  }
  const asUtc = Date.parse(`${created.replace(' ', 'T')}:00Z`)
  return Number.isNaN(asUtc) ? null : asUtc + MINUTE + FURTHEST_WEST
}

/** Whether InvenTree's own creation time proves an item older than a create sent at `sentAt`. */
export function createdBefore(created: unknown, sentAt: Date) {
  const latest = latestCreation(created)
  return latest !== null && latest < sentAt.getTime() - CLOCK_DRIFT
}

/**
 * A day whose midnight, in any zone InvenTree may keep, comes before every item a create sent at
 * `sentAt` can have made (`createdBefore`).
 */
export function dayBefore(sentAt: Date) {
  return new Date(sentAt.getTime() - 24 * 60 * MINUTE).toISOString().slice(0, 10)
}

/** The stock a run's preparation read, all of it before the run sent anything. */
export type StockHeldBefore = ReadonlySet<TargetRecord['pk']>

export interface ItemAge {
  pk: string
  created: unknown
}

/** Whether an item is proven older than the send, so it can't be what that create made. */
export function provenOlder(item: ItemAge, sentAt: Date, heldBefore: StockHeldBefore) {
  return heldBefore.has(item.pk) || createdBefore(item.created, sentAt)
}
