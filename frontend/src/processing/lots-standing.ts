/** Whether what Match shows of the batch's lots is so now. */
export type LotsStanding = 'current' | 'updating' | 'unavailable'

/** A read the page shows lots from: the batch revision it was made at, and how it stands. */
type Shown = {
  revision: string
  /** Its last read failed or paused. */
  failed: boolean
  /** It can be out of date at this same revision, as Match's search results can. */
  due: boolean
}

/**
 * How the lots and their matches stand together. The newest batch revision any read has named,
 * `others` included, is the batch now, so a read shown from an older one is behind: updating, or
 * unavailable if it can't be read.
 */
export function lotsStanding(
  shown: readonly Shown[],
  others: readonly (string | undefined)[] = [],
): LotsStanding {
  const named = [...shown.map((read) => read.revision), ...others].flatMap((revision) =>
    revision === undefined ? [] : [BigInt(revision)],
  )
  const newest = named.reduce((left, right) => (right > left ? right : left), 0n)
  const behind = shown.filter((read) => read.due || BigInt(read.revision) < newest)
  if (behind.some((read) => read.failed)) {
    return 'unavailable'
  }

  return behind.length ? 'updating' : 'current'
}
