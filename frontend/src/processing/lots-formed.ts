import type { CaptureSnapshotDto } from '@invimport/contracts'

/** How many current lots there are and when the last was formed; nothing while there are none. */
export function lotsFormed(lots: readonly CaptureSnapshotDto['lots'][number][]) {
  const current = lots.filter((lot) => !lot.retired)
  if (!current.length) {
    return undefined
  }

  const times = current.map((lot) => Date.parse(lot.formed_at))
  return { count: current.length, at: new Date(Math.max(...times)).toISOString() }
}
