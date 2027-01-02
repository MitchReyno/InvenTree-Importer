import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useLastView } from './useLastView'

type View = { name: string; batch?: object }

const show = (first: View | null) =>
  renderHook(({ view }: { view: View | null }) => useLastView(view), {
    initialProps: { view: first },
  })

it('gives the view while there is one, then the last', () => {
  const { result, rerender } = show({ name: 'first' })
  rerender({ view: { name: 'second' } })
  expect(result.current).toEqual({ name: 'second' })
  rerender({ view: null })
  expect(result.current).toEqual({ name: 'second' })
  rerender({ view: { name: 'third' } })
  expect(result.current).toEqual({ name: 'third' })
})

it('gives nothing before the first view', () => {
  const { result, rerender } = show(null)
  expect(result.current).toBeNull()
  rerender({ view: { name: 'first' } })
  rerender({ view: null })
  expect(result.current).toEqual({ name: 'first' })
})

it('takes a view that differs in a field only one of them has', () => {
  const batch = {}
  const { result, rerender } = show({ name: 'same', batch })
  rerender({ view: { name: 'same' } })
  rerender({ view: null })
  expect(result.current).toEqual({ name: 'same' })
})
