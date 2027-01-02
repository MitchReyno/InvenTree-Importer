import type { QueryState } from '@tanstack/react-query'
import { CATALOGUE_CHECK_MS } from '#/catalogue/check'

type Attempts = Pick<
  QueryState,
  'status' | 'fetchStatus' | 'isInvalidated' | 'dataUpdatedAt' | 'errorUpdateCount'
>

/** Each chunk on screen, by key: the failures it came with, and whether its first attempt is over. */
export type ChunkVisit = Map<string, { failures: number; settled: boolean }>

/**
 * The chunks that may be read: each that has had its first attempt since it came on screen, and the
 * first that hasn't. So first attempts go one at a time, and a chunk once settled is never turned
 * off while it shows, whatever the others do, since that would restart its timer. One that leaves
 * the screen starts over.
 */
export function openChunks(
  visit: ChunkVisit,
  keys: readonly string[],
  stateOf: (key: string) => Attempts | undefined,
  now: number,
): ReadonlySet<string> {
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
  const waiting = keys.find((key) => !visit.get(key)!.settled)

  return new Set(keys.filter((key) => key === waiting || visit.get(key)!.settled))
}
