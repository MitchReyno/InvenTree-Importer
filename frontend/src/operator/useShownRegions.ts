import { useId } from 'react'
import { shownRegion, type CaptureSnapshotDto, type ShownRegionDto } from '@invimport/contracts'

/** A region as the page shows it: what a command says was shown, and what says so to the operator. */
export interface ShownRegion {
  id: string
  /** What a move, a mark or an accepted suggestion sends. */
  shown: ShownRegionDto
  /** The names of the regions whose same-item mark with this one ends if it moves or is unmarked. */
  others: string[]
  /** The id of the text that says so. */
  noteId: string
  /** `noteId` when there is something to say, for the control that moves or unmarks it. */
  describedBy: string | undefined
}

/**
 * The only source of what a command sends as shown, so that it can't be sent unsaid. Gives nothing
 * for a region that isn't shown, or whose group has one that `names`, the regions on the page,
 * lacks.
 *
 * `stays` leaves out a region that the command keeps with this one, as a split can.
 */
export function useShownRegions(
  observations: CaptureSnapshotDto['evidence_observations'],
  names: ReadonlyMap<string, string>,
) {
  const listId = useId()

  return (id: string, stays: (other: string) => boolean = () => false): ShownRegion | null => {
    const shown = shownRegion(observations, id)
    // TODO(#1866): also drops what says the drawn ones are the same item, until all are drawn.
    if (!shown?.group.every((one) => names.has(one))) {
      return null
    }
    const others = shown.group
      .filter((other) => other !== id && !stays(other))
      .map((other) => names.get(other)!)
    const noteId = `${listId}-${id}`
    return { id, shown, others, noteId, describedBy: others.length ? noteId : undefined }
  }
}
