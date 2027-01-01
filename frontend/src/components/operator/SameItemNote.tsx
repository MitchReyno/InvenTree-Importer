import { Small } from '#/components/ui'
import { joinNames } from '#/media/removal'
import type { ShownRegion } from '#/operator/useShownRegions'

/** Says beside what moves a region which mark that ends, if it has one. */
export function SameItemNote({ region }: { region: ShownRegion | null }) {
  if (!region?.others.length) {
    return null
  }
  return (
    <Small id={region.noteId}>Same item as {joinNames(region.others)}. Moving it ends that.</Small>
  )
}
