import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useSlotFileDrop } from './useSlotFileDrop'

const drag = (type: string) => new Event(type, { bubbles: true, cancelable: true })

describe('useSlotFileDrop', () => {
  it('hands each drag in the slot to the target around it', () => {
    const slot = document.createElement('div')
    const inner = document.createElement('p')
    slot.append(inner)
    const target = { current: document.createElement('section') }
    const handlers = {
      onDragEnter: vi.fn(),
      onDragOver: vi.fn((event: { preventDefault: () => void }) => event.preventDefault()),
      onDragLeave: vi.fn(),
      onDrop: vi.fn(),
    }

    const calls = () => Object.values(handlers).map((handler) => handler.mock.calls.length)

    const { unmount } = renderHook(() => useSlotFileDrop(slot, target, handlers))

    inner.dispatchEvent(drag('dragenter'))
    expect(calls()).toEqual([1, 0, 0, 0])
    expect(handlers.onDragEnter.mock.lastCall?.[0]).toMatchObject({
      target: inner,
      currentTarget: target.current,
    })
    const over = drag('dragover')
    inner.dispatchEvent(over)
    // Its target allows a drop only by preventing the slot's own event.
    expect(over.defaultPrevented).toBe(true)
    inner.dispatchEvent(drag('dragleave'))
    expect(calls()).toEqual([1, 1, 1, 0])
    const files = { files: [new File(['data'], 'a.png')] }
    inner.dispatchEvent(Object.assign(drag('drop'), { dataTransfer: files }))
    expect(calls()).toEqual([1, 1, 1, 1])
    expect(handlers.onDrop.mock.lastCall?.[0]).toMatchObject({ dataTransfer: files })

    unmount()
    inner.dispatchEvent(drag('drop'))
    expect(calls()).toEqual([1, 1, 1, 1])
  })

  it('does nothing before there is a slot or a target', () => {
    const slot = document.createElement('div')
    const onDrop = vi.fn()
    const handlers = { onDragEnter: onDrop, onDragOver: onDrop, onDragLeave: onDrop, onDrop }
    const { rerender } = renderHook(
      ({ at }: { at: HTMLElement | null }) => useSlotFileDrop(at, { current: null }, handlers),
      { initialProps: { at: null as HTMLElement | null } },
    )

    slot.dispatchEvent(drag('drop'))
    rerender({ at: slot })
    slot.dispatchEvent(drag('drop'))
    expect(onDrop).not.toHaveBeenCalled()
  })
})
