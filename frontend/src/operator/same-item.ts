import { shownRegion, type CaptureSnapshotDto } from '@invimport/contracts'

/**
 * The regions whose same-item mark with this one ends if this one leaves them: the one it is marked
 * with or, when the others are marked with it, each of those.
 */
export function markedWith(
  observations: CaptureSnapshotDto['evidence_observations'],
  id: string,
): string[] {
  const head = observations.find((item) => item.id === id)?.same_item_as
  if (head) {
    return [head]
  }
  return shownRegion(observations, id)?.group.filter((other) => other !== id) ?? []
}
