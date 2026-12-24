import { renderHook } from '@testing-library/react'
import { StrictMode } from 'react'
import { expect, it } from 'vitest'
import { useMountSignal } from './useMountSignal'

it('useMountSignal runs while mounted, and is aborted before and after', () => {
  let before: AbortSignal | undefined
  const { result, unmount } = renderHook(
    () => {
      const signal = useMountSignal()
      before ??= signal()

      return signal
    },
    { wrapper: StrictMode },
  )
  const during = result.current()

  expect([before?.aborted, during.aborted]).toEqual([true, false])
  unmount()
  expect([during.aborted, result.current().aborted]).toEqual([true, true])
})
