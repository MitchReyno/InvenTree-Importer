/** Whether `value` is a later batch revision than `than`; an unread one is never later. */
export function isNewer(value: string | undefined, than: string | undefined) {
  return value !== undefined && than !== undefined && BigInt(value) > BigInt(than)
}

export interface BatchReads {
  /** The accepted revision, which every edit names. */
  accepted: string | undefined
  /** The revision Capture was last read or saved at. */
  capture: string | undefined
  /** The revisions the page's other reads of the batch show. */
  review: string | undefined
  workspace: string | undefined
  captureReading: boolean
  captureFailed: boolean
  /** The newer revision Capture was already read again for. */
  captureAskedFor: string | undefined
  reviewReading: boolean
  /** The open tab accepts newer values by itself, unless something is unsaved. */
  follows: boolean
  /**
   * The open tab shows newer values even over a draft, which keeps its own revision. It shows them
   * together with their review, while that is being read.
   */
  showsNewest: boolean
  unsaved: boolean
  /** The newest revision read when an unanswered command was sent; undefined with none unanswered. */
  sentAt: string | undefined
}

/** The newest of the revisions, or undefined with none read. */
export function newestOf(...revisions: (string | undefined)[]) {
  return revisions.reduce((newest, next) =>
    newest === undefined || isNewer(next, newest) ? next : newest,
  )
}

export interface BatchStanding {
  /** The newer batch Capture read becomes the accepted one now. */
  adopts: boolean
  /** The newer batch is on screen, accepted or not. */
  shows: boolean
  /** The newer revision only another read has seen, which Capture must be read again for. */
  readFor: string | undefined
  /** The batch moved on and the page keeps showing the earlier one, so the operator is told. */
  heldBack: boolean
}

/**
 * How the accepted batch stands to what the page's reads have seen. The reads land in any order, so
 * a different revision alone says nothing of who changed the batch: the page's own save, or a read
 * still to land, explains it first.
 */
export function batchStanding(reads: BatchReads): BatchStanding {
  const elsewhere = newestOf(reads.review, reads.workspace)
  const newer = isNewer(reads.capture, reads.accepted)
  const takes = reads.follows && !reads.unsaved
  const reviewDue = reads.showsNewest && reads.reviewReading && isNewer(reads.capture, reads.review)
  const unread = isNewer(elsewhere, reads.capture ?? reads.accepted) ? elsewhere : undefined
  const readable = !reads.captureReading && !reads.captureFailed
  const asked = unread !== undefined && unread === reads.captureAskedFor
  const stillUnread = unread !== undefined && (reads.captureFailed || (readable && asked))
  // Only a change first read since a command was sent can be that command's own.
  const ownPerhaps =
    reads.sentAt !== undefined && isNewer(newestOf(reads.capture, elsewhere), reads.sentAt)
  const keepsEarlier = newer ? !takes && !reads.showsNewest : stillUnread
  return {
    adopts: newer && takes && reads.sentAt === undefined && !reviewDue,
    shows: newer && reads.showsNewest && !reviewDue,
    readFor: readable && !asked ? unread : undefined,
    heldBack: keepsEarlier && !ownPerhaps,
  }
}
