import { expect, test } from 'vitest'
import { CATALOGUE_CHECK_MS } from '#/catalogue/check'
import { settledChunks, type ChunkVisit } from './settled-chunks'

type State = NonNullable<ReturnType<Parameters<typeof settledChunks>[2]>>

const NOW = 1_000_000
const read: State = {
  status: 'success',
  fetchStatus: 'idle',
  isInvalidated: false,
  dataUpdatedAt: NOW,
  errorUpdateCount: 0,
}
const failed: State = { ...read, status: 'error', dataUpdatedAt: 0, errorUpdateCount: 1 }

const fetching = (state: State): State => ({ ...state, fetchStatus: 'fetching' })

/** Two chunks seen over a visit, each call with the cache as it is then. */
function visiting() {
  const visit: ChunkVisit = new Map()

  return (first?: State, second?: State, keys = ['1', '2']) =>
    settledChunks(visit, keys, (key) => (key === '1' ? first : second), NOW)
}

test('the next chunk waits for the first attempt at the one before, which may fail', () => {
  const settled = visiting()
  expect(settled()).toBe(0)
  expect(settled(fetching({ ...read, status: 'pending', dataUpdatedAt: 0 }))).toBe(0)
  expect(settled(failed)).toBe(1)
  expect(settled(failed, read)).toBe(2)
})

test.each([
  ['being read again', fetching(read)],
  ['retried after failing with nothing read', fetching({ ...failed, status: 'pending' })],
  ['failed again', { ...failed, errorUpdateCount: 2 }],
  ['overtaken by a change', fetching({ ...read, isInvalidated: true })],
  ['long unread', { ...read, dataUpdatedAt: NOW - 2 * CATALOGUE_CHECK_MS }],
])('a chunk once settled stays so while it shows: %s', (_, later) => {
  const settled = visiting()
  expect(settled(read, read)).toBe(2)
  expect(settled(later, read)).toBe(2)
})

test('a return to chunks left stale or failed reads one at a time', () => {
  const stale = { ...read, dataUpdatedAt: NOW - CATALOGUE_CHECK_MS }
  for (const left of [stale, failed]) {
    const settled = visiting()
    settled(read, read)
    settled(read, read, [])
    expect(settled(left, left)).toBe(0)
    expect(settled(fetching(left), left)).toBe(0)
    expect(settled(read, left)).toBe(1)
  }
})
