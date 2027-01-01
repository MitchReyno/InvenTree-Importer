import { act, renderHook } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { useDraft, useFieldDraft } from './draft'

function renderDraft(saved: string) {
  const report = vi.fn()
  const view = renderHook(({ value }) => useDraft(value, report), {
    initialProps: { value: saved },
  })
  return { ...view, report }
}

test('a clean draft follows a new saved value without ever reporting dirty', () => {
  const { result, rerender, report } = renderDraft('Resistor')
  rerender({ value: 'Carbon resistor' })
  expect(result.current[0]).toBe('Carbon resistor')
  expect(result.current[2]).toBe(false)
  expect(report).not.toHaveBeenCalledWith(true)
})

test('a dirty draft keeps its value and stays dirty when the saved value changes', () => {
  const { result, rerender, report } = renderDraft('Resistor')
  act(() => result.current[1]('Metal film'))
  expect(report).toHaveBeenLastCalledWith(true)
  rerender({ value: 'Carbon resistor' })
  expect(result.current[0]).toBe('Metal film')
  expect(result.current[2]).toBe(true)
  expect(report).toHaveBeenLastCalledWith(true)
})

test('a save that catches up with the draft makes it clean', () => {
  const { result, rerender, report } = renderDraft('Resistor')
  act(() => result.current[1]('Metal film'))
  rerender({ value: 'Metal film' })
  expect(result.current[2]).toBe(false)
  expect(report).toHaveBeenLastCalledWith(false)
  rerender({ value: 'Later' })
  expect(result.current[0]).toBe('Later')
  expect(result.current[2]).toBe(false)
})

test('typing back to the saved value, or reset, releases the guard', () => {
  const { result, report } = renderDraft('Resistor')
  act(() => result.current[1]('Metal film'))
  act(() => result.current[1]('Resistor'))
  expect(result.current[2]).toBe(false)
  expect(report).toHaveBeenLastCalledWith(false)
  act(() => result.current[1]('Metal film'))
  act(() => result.current[3]())
  expect(result.current[0]).toBe('Resistor')
  expect(report).toHaveBeenLastCalledWith(false)
})

test('closing the editor with a draft releases the guard', () => {
  const { result, unmount, report } = renderDraft('Resistor')
  act(() => result.current[1]('Metal film'))
  unmount()
  expect(report).toHaveBeenLastCalledWith(false)
})

function renderField(saved: string) {
  const report = vi.fn()
  const view = renderHook(
    ({ value }) => useFieldDraft(value, report, { normalize: (text) => text.trim() }),
    { initialProps: { value: saved } },
  )
  return { ...view, report }
}

test('a value saved over the one a draft was made from waits for Keep mine or the new value', () => {
  const { result, rerender } = renderField('Resistor')
  act(() => result.current.setValue('Metal film'))
  expect(result.current.changed).toBe(false)
  rerender({ value: 'Carbon resistor' })
  expect(result.current.changed).toBe(true)
  expect(result.current.value).toBe('Metal film')

  act(() => result.current.keep())
  expect(result.current.changed).toBe(false)
  expect(result.current.value).toBe('Metal film')

  rerender({ value: 'Thin film' })
  expect(result.current.changed).toBe(true)
  act(() => result.current.reset())
  expect(result.current.value).toBe('Thin film')
  expect(result.current.dirty).toBe(false)
})

test('a save sends the normalised draft over the saved value it replaces, then reads as saved', async () => {
  const { result, rerender, report } = renderField('Resistor')
  const send = vi.fn(async () => true)
  act(() => result.current.setValue(' Metal film '))
  await act(() => result.current.save(send))
  expect(send).toHaveBeenCalledExactlyOnceWith('Metal film', 'Resistor')
  expect(result.current.value).toBe('Metal film')
  expect(result.current.dirty).toBe(false)
  expect(report).toHaveBeenLastCalledWith(false)

  // Whatever is read back next is followed, though someone has saved over it already.
  rerender({ value: 'Thin film' })
  expect(result.current.value).toBe('Thin film')
  expect(result.current.changed).toBe(false)
})

test('the operator’s own save whose answer was lost is not someone else’s change', async () => {
  const { result, rerender } = renderField('Resistor')
  act(() => result.current.setValue('Metal film'))
  await act(() => result.current.save(async () => false))
  act(() => result.current.setValue('Metal film 1%'))
  rerender({ value: 'Metal film' })
  expect(result.current.changed).toBe(false)
  expect(result.current.dirty).toBe(true)

  const send = vi.fn(async () => true)
  await act(() => result.current.save(send))
  expect(send).toHaveBeenCalledExactlyOnceWith('Metal film 1%', 'Metal film')
})

test('while a pick is read the field keeps what it showed, and is then asked about', () => {
  const { result, rerender, report } = renderField('Resistor')
  act(() => result.current.setReading(true))
  expect(report).toHaveBeenLastCalledWith(true)
  rerender({ value: 'Carbon resistor' })
  expect(result.current.value).toBe('Resistor')
  act(() => {
    result.current.setValue('Metal film')
    result.current.setReading(false)
  })
  expect(result.current.changed).toBe(true)
})

test('a pick that can’t be read, or is given up, leaves what was shown, and a newer value is asked about', () => {
  const { result, rerender, report } = renderField('Resistor')
  act(() => result.current.setReading(true))
  rerender({ value: 'Carbon resistor' })
  act(() => result.current.setReading(false))
  expect(result.current.value).toBe('Resistor')
  expect(result.current.changed).toBe(true)
  expect(report).toHaveBeenLastCalledWith(true)
  act(() => result.current.reset())
  expect(result.current.value).toBe('Carbon resistor')
})

test('a pick that can’t be read leaves the field clean when nothing was saved meanwhile', () => {
  const { result, report } = renderField('Resistor')
  act(() => result.current.setReading(true))
  act(() => result.current.setReading(false))
  expect(result.current.dirty).toBe(false)
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a value saved over the operator’s own while a pick is read is asked about', async () => {
  const { result, rerender } = renderField('Resistor')
  act(() => result.current.setValue('Metal film'))
  await act(() => result.current.save(async () => true))
  act(() => result.current.setReading(true))
  rerender({ value: 'Theirs' })
  expect(result.current.value).toBe('Metal film')
  act(() => {
    result.current.setValue('Thin film')
    result.current.setReading(false)
  })
  expect(result.current.changed).toBe(true)
})

test('typing what was saved meanwhile stays typed while a pick is read', () => {
  const { result, rerender } = renderField('Resistor')
  act(() => result.current.setReading(true))
  rerender({ value: 'Carbon resistor' })
  act(() => result.current.setValue('Carbon resistor'))
  expect(result.current.value).toBe('Carbon resistor')
})

test('a choice that landed while another is read is dropped', () => {
  let landed = false
  const { result, rerender } = renderHook(() => useDraft('', vi.fn(), () => landed))
  act(() => result.current[1]('Resistance'))
  act(() => result.current[4].setReading(true))
  landed = true
  rerender()
  expect(result.current[0]).toBe('')
})

test('an editor that has closed no longer reports, since its source may be another’s', () => {
  const report = vi.fn()
  const { result, unmount } = renderHook(() => useFieldDraft('A', report))
  unmount()
  report.mockClear()
  act(() => result.current.reset())
  expect(report).not.toHaveBeenCalled()
})
