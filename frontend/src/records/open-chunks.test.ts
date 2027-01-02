import { expect, test } from 'vitest'
import { CATALOGUE_CHECK_MS } from '#/catalogue/check'
import { openChunks, type ChunkVisit } from './open-chunks'

type State = NonNullable<ReturnType<Parameters<typeof openChunks>[2]>>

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
    [...openChunks(visit, keys, (key) => (key === '2' ? second : first), NOW)].join()
}

test('the next chunk waits for the first attempt at the one before, which may fail', () => {
  const open = visiting()
  expect(open()).toBe('1')
  expect(open(fetching({ ...read, status: 'pending', dataUpdatedAt: 0 }))).toBe('1')
  expect(open(failed)).toBe('1,2')
  expect(open(failed, read)).toBe('1,2')
})

test.each([
  ['being read again', fetching(read)],
  ['retried after failing with nothing read', fetching({ ...failed, status: 'pending' })],
  ['failed again', { ...failed, errorUpdateCount: 2 }],
  ['overtaken by a change', fetching({ ...read, isInvalidated: true })],
  ['long unread', { ...read, dataUpdatedAt: NOW - 2 * CATALOGUE_CHECK_MS }],
])('a chunk once settled stays so while it shows: %s', (_, later) => {
  const open = visiting()
  expect(open(read, read)).toBe('1,2')
  expect(open(later, read)).toBe('1,2')
})

test('a return to chunks left stale or failed reads one at a time', () => {
  const stale = { ...read, dataUpdatedAt: NOW - CATALOGUE_CHECK_MS }
  for (const left of [stale, failed]) {
    const open = visiting()
    open(read, read)
    open(read, read, [])
    expect(open(left, left)).toBe('1')
    expect(open(fetching(left), left)).toBe('1')
    expect(open(read, left)).toBe('1,2')
  }
})

test('a settled chunk stays open while a new one before it has its first attempt', () => {
  const open = visiting()
  open(read, read)
  expect(open(undefined, read, ['3', '2'])).toBe('3,2')
  expect(open(undefined, read, ['3', '2', '4'])).toBe('3,2')
  expect(open(read, read, ['3', '2', '4'])).toBe('3,2,4')
})
