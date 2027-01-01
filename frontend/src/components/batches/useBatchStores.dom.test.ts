import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useBatchStores } from './useBatchStores'

it('keeps a batch’s stores across renders, and gives another batch its own', () => {
  const { result, rerender } = renderHook(({ id }) => useBatchStores(id), {
    initialProps: { id: 'one' },
  })
  const first = { ...result.current }

  rerender({ id: 'one' })
  expect(result.current.sharperRequests).toBe(first.sharperRequests)
  expect(result.current.drawerRestore).toBe(first.drawerRestore)
  expect(result.current.answerOutcomes).toBe(first.answerOutcomes)
  expect(result.current.savedStatus).toBe(first.savedStatus)

  rerender({ id: 'two' })
  expect(result.current.sharperRequests).not.toBe(first.sharperRequests)
  expect(result.current.drawerRestore).not.toBe(first.drawerRestore)
  expect(result.current.answerOutcomes).not.toBe(first.answerOutcomes)
  expect(result.current.savedStatus).not.toBe(first.savedStatus)
})
