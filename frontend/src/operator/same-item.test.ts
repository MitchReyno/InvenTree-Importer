import type { CaptureSnapshotDto } from '@invimport/contracts'
import { expect, test } from 'vitest'
import { markedWith } from './same-item'

const region = (id: string, same_item_as?: string) => ({
  id,
  status: 'active',
  lot_id: 'lot',
  ...(same_item_as ? { same_item_as } : {}),
})

const regions = [
  region('a'),
  region('b', 'a'),
  region('c', 'a'),
  region('d'),
] as unknown as CaptureSnapshotDto['evidence_observations']

test('a region is marked with the one it names, and that one with each that names it', () => {
  expect(markedWith(regions, 'b')).toEqual(['a'])
  expect(markedWith(regions, 'a')).toEqual(['b', 'c'])
  expect(markedWith(regions, 'd')).toEqual([])
  expect(markedWith(regions, 'gone')).toEqual([])
})
