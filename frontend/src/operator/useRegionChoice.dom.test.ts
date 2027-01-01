import { act, renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'
import { deferred } from '#/test/deferred'
import { regionPlace, useRegionChoice } from './useRegionChoice'

const region = (id: string, lot: string | null, sameAs?: string, revision = '1') => ({
  id,
  status: 'active' as const,
  lot_id: lot,
  revision,
  ...(sameAs ? { same_item_as: sameAs } : {}),
})

const alone = [region('one', 'a'), region('two', 'a'), region('three', 'a')]

test.each([
  ['its lot changes', [region('one', 'b'), alone[1], alone[2]]],
  ['it leaves every lot', [region('one', null), alone[1], alone[2]]],
  ['it is marked the same as another', [region('one', 'a', 'two'), alone[1], alone[2]]],
  ['another is marked the same as it', [alone[0], region('two', 'a', 'one'), alone[2]]],
  [
    'a mark joined it whose photo is gone',
    [region('one', 'a', undefined, '2'), alone[1], alone[2]],
  ],
  ['it is removed', [alone[1], alone[2]]],
])('a region’s place changes when %s', (_what, next) => {
  expect(regionPlace(next, 'one')).not.toBe(regionPlace(alone, 'one'))
})

test('a region’s place ignores other regions and the order they are read in', () => {
  const marked = [region('one', 'a', 'two'), region('two', 'a'), region('three', 'a')]
  const later = [region('three', 'b'), region('two', 'a'), region('one', 'a', 'two')]

  expect(regionPlace(later, 'one')).toBe(regionPlace(marked, 'one'))
})

function choice(place = 'here') {
  return renderHook(
    ({ at }) =>
      useRegionChoice(
        () => at,
        (value) => value === at,
      ),
    { initialProps: { at: place } },
  )
}

test('a choice is dropped, and said to be, once the place it was made on changes', () => {
  const { result, rerender } = choice()
  expect(result.current).toMatchObject({ value: '', dropped: false })
  act(() => result.current.choose('b'))
  expect(result.current).toMatchObject({ value: 'b', dropped: false })
  rerender({ at: 'elsewhere' })
  expect(result.current).toMatchObject({ value: '', dropped: true })

  act(() => result.current.choose('c'))
  expect(result.current).toMatchObject({ value: 'c', dropped: false })
})

test('the operator’s own saved command clears the choice without calling it dropped', async () => {
  const { result, rerender } = choice()
  const saved = deferred<boolean>()
  act(() => result.current.choose('b'))
  let sent: Promise<void> = Promise.resolve()
  act(() => {
    sent = result.current.send(() => saved.promise)
  })
  rerender({ at: 'elsewhere' })
  expect(result.current).toMatchObject({ value: '', dropped: false })
  await act(async () => {
    saved.resolve(true)
    await sent
  })

  expect(result.current).toMatchObject({ value: '', dropped: false })
})

test('a command that wasn’t saved keeps the choice until the place changes', async () => {
  const { result, rerender } = choice()
  act(() => result.current.choose('b'))
  await act(() => result.current.send(async () => false))
  expect(result.current).toMatchObject({ value: 'b', dropped: false })
  rerender({ at: 'elsewhere' })

  expect(result.current).toMatchObject({ value: '', dropped: true })
})

test('a dropped choice stays dropped when its region goes back to where it was', () => {
  const { result, rerender } = choice()
  act(() => result.current.choose('b'))
  rerender({ at: 'elsewhere' })
  rerender({ at: 'here' })

  expect(result.current).toMatchObject({ value: '', dropped: true })
})

test('a choice the batch shows as done is forgotten, whatever happens to the region next', async () => {
  const { result, rerender } = choice()
  act(() => result.current.choose('b'))
  await act(() => result.current.send(async () => false))
  rerender({ at: 'b' })
  expect(result.current).toMatchObject({ value: '', dropped: false })
  rerender({ at: 'elsewhere' })

  expect(result.current).toMatchObject({ value: '', dropped: false })
})
