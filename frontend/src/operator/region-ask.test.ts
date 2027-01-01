import type { CaptureSnapshotDto } from '@invimport/contracts'
import { expect, test } from 'vitest'
import { isSameItem, showsAsk } from './region-ask'

const region = (id: string, lot_id: string, same_item_as?: string) => ({
  id,
  status: 'active',
  lot_id,
  ...(same_item_as ? { same_item_as } : {}),
})

const read = (...regions: unknown[]) => regions as CaptureSnapshotDto['evidence_observations']

const pair = read(region('a', 'one'), region('b', 'one', 'a'))

test('two regions are one item whichever of them the group shows under', () => {
  expect(isSameItem(pair, 'a', 'b')).toBe(true)
  expect(isSameItem(pair, 'b', 'a')).toBe(true)
  expect(isSameItem(read(region('a', 'one'), region('b', 'one')), 'a', 'b')).toBe(false)
  expect(isSameItem(pair, 'gone', 'a')).toBe(false)
})

test('a batch shows what was asked once the region is where it was to go, or as it was marked', () => {
  expect(showsAsk(pair, { observationId: 'a', lotId: 'one' })).toBe(true)
  expect(showsAsk(pair, { observationId: 'a', lotId: null })).toBe(false)
  expect(showsAsk(pair, { observationId: 'a', sameAs: 'b' })).toBe(true)
  expect(showsAsk(pair, { observationId: 'gone', lotId: 'one' })).toBe(false)
})

test('a region is parted once one it was marked with shows apart from it', () => {
  const ask = { observationId: 'b', partedFrom: ['a'] }
  expect(showsAsk(pair, ask)).toBe(false)
  expect(showsAsk(read(region('a', 'one'), region('b', 'one')), ask)).toBe(true)
  // The other one's photo was deleted.
  expect(showsAsk(read(region('b', 'one')), ask)).toBe(false)
})
