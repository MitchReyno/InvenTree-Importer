import type { CaptureSnapshotDto } from '@invimport/contracts'
import { same } from './replan'

type Read = Pick<CaptureSnapshotDto, 'revision' | 'cursor' | 'evidence_observations'>

/**
 * Whether a read shows something later than the batch on screen: a higher revision or, since
 * deleting or restoring a photo raises none, other regions read after a later event.
 */
export function isLaterRead(read: Read, shown: Read) {
  if (read === shown) {
    return false
  }
  const [revision, before] = [BigInt(read.revision), BigInt(shown.revision)]
  if (revision !== before) {
    return revision > before
  }
  return (
    BigInt(read.cursor.sequence) > BigInt(shown.cursor.sequence) &&
    !same(read.evidence_observations, shown.evidence_observations)
  )
}
