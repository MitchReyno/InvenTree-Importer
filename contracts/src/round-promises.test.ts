import { expect, test } from 'vitest'
import {
  CHANGE_PROMISES,
  FILE_PROMISES,
  LOT_PROMISES,
  ORDER_PROMISES,
  PROVENANCE_PROMISES,
  RECORD_PROMISES,
  ROUND_PROMISES,
} from './round-promises.ts'

test('each promise is kept by the tests of one list alone, and says something of its own', () => {
  const lists = [
    LOT_PROMISES,
    CHANGE_PROMISES,
    FILE_PROMISES,
    PROVENANCE_PROMISES,
    RECORD_PROMISES,
    ORDER_PROMISES,
  ]
  const keys = lists.flatMap((list) => Object.keys(list))
  expect(new Set(keys).size).toBe(keys.length)
  expect(Object.keys(ROUND_PROMISES).sort()).toEqual([...keys].sort())
  const said = Object.values(ROUND_PROMISES)
  expect(new Set(said).size).toBe(said.length)
})
