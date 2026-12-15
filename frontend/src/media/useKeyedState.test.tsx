import { act, renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'

import { useKeyedState } from './useKeyedState'

test('a key that comes back starts again from the initial value', () => {
  const { result, rerender } = renderHook(({ key }) => useKeyedState(key, 1), {
    initialProps: { key: 'a' },
  })
  act(() => result.current[1](() => 2))
  expect(result.current[0]).toBe(2)
  rerender({ key: 'b' })
  expect(result.current[0]).toBe(1)
  rerender({ key: 'a' })
  expect(result.current[0]).toBe(1)
})

test("an update made under an earlier key doesn't reach the current one", () => {
  const { result, rerender } = renderHook(({ key }) => useKeyedState(key, 1), {
    initialProps: { key: 'a' },
  })
  const updateA = result.current[1]
  rerender({ key: 'b' })
  act(() => updateA(() => 3))
  expect(result.current[0]).toBe(1)
  act(() => result.current[1]((current) => current + 1))
  expect(result.current[0]).toBe(2)
})
