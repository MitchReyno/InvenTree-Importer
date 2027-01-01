import { expect, test } from 'vitest'
import { batch, context, id } from '#/test/records-stage'
import { withKeptReads } from './kept-reads'

const [first, second, ...rest] = batch.observations
const earlier = { ...batch, observations: [first, ...rest] }

test('a batch read before a record was is given that record', () => {
  expect(withKeptReads(earlier, batch).observations).toEqual([first, ...rest, second])
})

test('a batch that holds every record shown is left as it is', () => {
  expect(withKeptReads(batch, earlier)).toBe(batch)
  expect(withKeptReads(batch, null)).toBe(batch)
})

test('a record of another batch or target is not carried over', () => {
  expect(withKeptReads(earlier, { ...batch, id: id(2) })).toBe(earlier)
  expect(withKeptReads({ ...earlier, target_context_id: id(3) }, batch).target_context_id).not.toBe(
    context,
  )
  expect(withKeptReads({ ...earlier, target_context_id: id(3) }, batch).observations).toHaveLength(
    earlier.observations.length,
  )
})
