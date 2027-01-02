import type { QueryState } from '@tanstack/react-query'
import { CATALOGUE_CHECK_MS } from '#/catalogue/check'

type Attempts = Pick<
  QueryState,
  'status' | 'fetchStatus' | 'isInvalidated' | 'dataUpdatedAt' | 'errorUpdateCount'
>

/** Each chunk on screen, by key: the failures it came with, and whether its first attempt is over. */
export type ChunkVisit = Map<string, { failures: number; settled: boolean }>

/**
 * How many chunks, in order, have had their first attempt since they came on screen; the next one
 * may start. A chunk stays settled while it shows, failed or being read again, so each keeps its
 * own retry timer. One that leaves the screen starts over, so a return reads one at a time too.
 */
export function settledChunks(
  visit: ChunkVisit,
  keys: readonly string[],
  stateOf: (key: string) => Attempts | undefined,
  now: number,
) {
  for (const key of visit.keys()) {
    if (!keys.includes(key)) {
      visit.delete(key)
    }
  }
  for (const key of keys) {
    const state = stateOf(key)
    const seen = visit.get(key) ?? { failures: state?.errorUpdateCount ?? 0, settled: false }
    visit.set(key, seen)
    const fresh =
      state?.status === 'success' &&
      !state.isInvalidated &&
      now - state.dataUpdatedAt < CATALOGUE_CHECK_MS
    const failed = (state?.errorUpdateCount ?? 0) > seen.failures
    seen.settled ||= state?.fetchStatus === 'idle' && (fresh || failed)
  }
  const waiting = keys.findIndex((key) => !visit.get(key)!.settled)

  return waiting === -1 ? keys.length : waiting
}
