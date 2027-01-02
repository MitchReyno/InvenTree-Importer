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

it('keeps one subject’s work from the next, which is drawn once that is gone', () => {
  const { result, rerender } = renderHook(
    ({ name }: { name: string | null }) =>
      useKeptForm(name === null ? null : { name }, vi.fn(), name ?? undefined),
    { initialProps: { name: 'a.pdf' as string | null } },
  )
  act(() => result.current.reportFor('fetch')(true))
  rerender({ name: 'b.pdf' })
  const kept = { shown: { name: 'a.pdf' }, closed: true, subject: 'a.pdf' }
  expect(result.current).toMatchObject(kept)
  rerender({ name: null })
  rerender({ name: 'b.pdf' })
  expect(result.current).toMatchObject(kept)
  act(() => result.current.discard())
  expect(result.current).toMatchObject({
    shown: { name: 'b.pdf' },
    closed: false,
    subject: 'b.pdf',
  })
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
