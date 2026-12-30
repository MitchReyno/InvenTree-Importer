import { renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { CaptureEditDto } from '@invimport/contracts'
import { batch } from '#/test/operator-review'
import { useReplan, type Replaced } from './replan'

const change: CaptureEditDto['change'] = { kind: 'batch', archived: false }

/** Plans one edit over `over` against each newer reading in turn. */
function plans() {
  const { result } = renderHook(() => useReplan())
  return (over: Replaced, now: Replaced | null) =>
    result.current(
      over,
      () => now,
      () => change,
    )(batch)
}

const problem = (said: RegExp) => ({ problem: expect.stringMatching(said) })

test('an edit is planned again while what it replaces is as it was', () => {
  const plan = plans()
  expect(plan({ label: 'A' }, { label: 'A', quantity: '3' })).toEqual({ change })
  // Key order and an absent value are not a change.
  expect(plan({ at: { x: 1, y: 2 }, note: null }, { at: { y: 2, x: 1 } })).toEqual({ change })
})

test('a changed value is told once, and again only when it changes again', () => {
  const plan = plans()
  expect(plan({ label: 'A' }, { label: 'B' })).toEqual(problem(/^Its label changed/))
  expect(plan({ label: 'A' }, { label: 'C' })).toEqual(problem(/^Its label changed/))
  expect(plan({ label: 'A' }, { label: 'C' })).toEqual({ change })
})

test('what was told about an earlier edit says nothing of the next', () => {
  const plan = plans()
  plan({ label: 'A' }, { label: 'B' })
  expect(plan({ label: 'C' }, { label: 'B' })).toEqual(problem(/^Its label changed/))
})

test('every changed value is named, and one that is gone says so', () => {
  const plan = plans()
  expect(plan({ label: 'A', quantity: '1' }, { label: 'B', quantity: '2' })).toEqual(
    problem(/^Its label and quantity changed/),
  )
  expect(plan({ label: 'A' }, null)).toEqual(problem(/no longer in the batch/))
})

test('an edit naming a record the newer batch lacks says so', () => {
  const { result } = renderHook(() => useReplan())
  const planned = result.current(
    {},
    () => ({}),
    () => {
      throw new Error('A draft this Part used was retired.')
    },
  )
  expect(planned(batch)).toEqual({ problem: 'A draft this Part used was retired.' })
})
