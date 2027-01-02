import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { savedValuesInterval, useSavedValuesRecovery } from './useSavedValuesRecovery'

it.each([
  [false, false, false],
  [false, true, 5_000],
  [15_000, false, 15_000],
  [15_000, true, 5_000],
  [2_000, true, 2_000],
] as const)(
  'savedValuesInterval of a poll of %s, unavailable %s, is %s',
  (poll, unavailable, ms) => {
    expect(savedValuesInterval(poll, unavailable)).toBe(ms)
  },
)

type Read = { unavailable?: boolean; value?: string; order?: number }

function watching(first: Read) {
  const recovered = vi.fn()
  const view = renderHook(
    ({ unavailable = false, value, order }: Read) =>
      useSavedValuesRecovery(unavailable, { verifiedData: value, verifiedOrder: order }, recovered),
    { initialProps: first },
  )

  return { recovered, then: view.rerender }
}

it('useSavedValuesRecovery takes the first read verified since the outage, once', () => {
  const { recovered, then } = watching({ value: 'a', order: 3 })
  then({ value: 'b', order: 5 })
  then({ unavailable: true })
  // The retained read from before the outage can count again before a new one lands.
  then({ value: 'b', order: 5 })
  then({})
  expect(recovered).not.toHaveBeenCalled()

  then({ value: 'c', order: 6 })
  then({ value: 'd', order: 9 })
  expect(recovered).toHaveBeenCalledExactlyOnceWith('c')
})

it('useSavedValuesRecovery takes one that started before the outage was noticed, or read the same', () => {
  const { recovered, then } = watching({ value: 'a', order: 3 })
  then({ unavailable: true, value: 'a', order: 3 })
  then({ value: 'a', order: 4 })
  expect(recovered).toHaveBeenCalledExactlyOnceWith('a')
})
