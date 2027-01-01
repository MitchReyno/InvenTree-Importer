import { shownRegion, type CaptureSnapshotDto } from '@invimport/contracts'

/** What a move or a mark asked of a region. */
export type RegionAsk = { observationId: string } & (
  | { lotId: string | null }
  | { sameAs: string }
  /** The regions it was shown as one item with, and asked to be parted from. */
  | { partedFrom: string[] }
)

type Observations = CaptureSnapshotDto['evidence_observations']

/** Whether the two show as one item, whichever of its regions they are shown under. */
export function isSameItem(observations: Observations, id: string, other: string) {
  return shownRegion(observations, id)?.group.includes(other) ?? false
}

/** Whether the batch shows what was asked, as after a save whose answer was lost. */
export function showsAsk(observations: Observations, ask: RegionAsk) {
  const shown = shownRegion(observations, ask.observationId)
  if (!shown) {
    return false
  }
  if ('lotId' in ask) {
    return shown.lot_id === ask.lotId
  }
  if ('sameAs' in ask) {
    return shown.group.includes(ask.sameAs)
  }
  // Alone because the others' photos were deleted is not parted.
  const others = ask.partedFrom.filter((id) => shownRegion(observations, id))
  return others.length > 0 && !others.some((id) => shown.group.includes(id))
}
