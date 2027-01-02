import { renderHook } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { useReadCount } from './useReadCount'

test('a form is told of reads that overlap until the last one ends', () => {
  const onReading = vi.fn()
  const { result, rerender } = renderHook(() => useReadCount(onReading))
  result.current(true)
  rerender()
  result.current(true)
  result.current(false)
  expect(onReading).toHaveBeenLastCalledWith(true)
  result.current(false)
  expect(onReading).toHaveBeenLastCalledWith(false)
})
