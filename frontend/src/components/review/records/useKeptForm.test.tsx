import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useKeptForm } from './useKeptForm'

type View = { name: string }

function show(view: View | null) {
  const report = vi.fn()
  const { result, rerender } = renderHook(
    (props: { view: View | null }) => useKeptForm(props.view, report),
    {
      initialProps: { view },
    },
  )
  return { result, report, give: (next: View | null) => rerender({ view: next }) }
}

it('keeps the last view while there is unsaved work, and no longer', () => {
  const { result, report, give } = show({ name: 'Carbon' })
  act(() => result.current.reportFor('value')(true))
  give(null)
  expect(result.current).toMatchObject({ shown: { name: 'Carbon' }, closed: true })
  expect(report).toHaveBeenLastCalledWith(true)
  act(() => result.current.reportFor('value')(false))
  expect(result.current.shown).toBeNull()
  expect(report).toHaveBeenLastCalledWith(false)
})

it('shows nothing once the view goes with no work, and the new one when it is back', () => {
  const { result, give } = show({ name: 'Carbon' })
  give(null)
  expect(result.current.shown).toBeNull()
  give({ name: 'Metal' })
  expect(result.current).toMatchObject({ shown: { name: 'Metal' }, closed: false })
})

it('discards the work of every part of the form', () => {
  const { result, report, give } = show({ name: 'Carbon' })
  act(() => {
    result.current.reportFor('value')(true)
    result.current.reportFor('mapping')(true)
  })
  give(null)
  act(() => result.current.discard())
  expect(result.current.shown).toBeNull()
  expect(report).toHaveBeenLastCalledWith(false)
})
