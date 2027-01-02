import { renderHook } from '@testing-library/react'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { expect, test } from 'vitest'
import { useShownRegions } from './useShownRegions'

const region = (id: string, same_item_as?: string) => ({
  id,
  status: 'active',
  lot_id: 'lot',
  ...(same_item_as ? { same_item_as } : {}),
})

const observations = [
  region('a'),
  region('b', 'a'),
  region('c', 'a'),
  region('d'),
] as unknown as CaptureSnapshotDto['evidence_observations']
const names = new Map([
  ['a', 'Bag'],
  ['b', 'Reel'],
  ['c', 'Tube'],
  ['d', 'Box'],
])

const regionsOf = (named: ReadonlyMap<string, string>) =>
  renderHook(() => useShownRegions(observations, named)).result.current

test('gives what a command sends of a region together with the names of those it parts from', () => {
  const regionOf = regionsOf(names)
  const group = { lot_id: 'lot', group: ['a', 'b', 'c'] }

  const head = regionOf('a')
  expect(head).toMatchObject({ id: 'a', shown: group, others: ['Reel', 'Tube'] })
  expect(head?.describedBy).toBe(head?.noteId)
  expect(regionOf('b')).toMatchObject({ shown: group, others: ['Bag', 'Tube'] })
  expect(regionOf('b')?.noteId).not.toBe(head?.noteId)
  expect(regionOf('b', (other) => other === 'c')).toMatchObject({ shown: group, others: ['Bag'] })
  expect(regionOf('d')).toMatchObject({
    shown: { lot_id: 'lot', group: ['d'] },
    others: [],
    describedBy: undefined,
  })
})

test('gives nothing to send while one of the group is not named on the page', () => {
  const regionOf = regionsOf(new Map([...names].filter(([id]) => id !== 'c')))
  expect(regionOf('a')).toBeNull()
  expect(regionOf('b')).toBeNull()
  expect(regionOf('d')).not.toBeNull()
  expect(regionOf('gone')).toBeNull()
})
