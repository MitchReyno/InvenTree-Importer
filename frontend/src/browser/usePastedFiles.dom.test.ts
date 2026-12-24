import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePastedFiles } from './usePastedFiles'

const PHOTO = new File(['photo'], 'photo.png', { type: 'image/png' })

/** Pastes these files into the element made from this markup. */
function paste(html: string, files: File[] = [PHOTO]) {
  document.body.innerHTML = html
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { files } })
  const target = document.querySelector('[data-target]') ?? document.body
  target.dispatchEvent(event)

  return event
}

describe('usePastedFiles', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('takes files pasted on the page', () => {
    const onFiles = vi.fn()
    const { unmount } = renderHook(() => usePastedFiles(onFiles))

    expect(paste('<p data-target>Text</p>').defaultPrevented).toBe(true)
    expect(onFiles.mock.calls).toEqual([[[PHOTO]]])
    paste('<div contenteditable="false" data-target></div>')
    expect(onFiles).toHaveBeenCalledTimes(2)
    unmount()
    paste('')
    expect(onFiles).toHaveBeenCalledTimes(2)
  })

  it.each([
    '<input data-target />',
    '<textarea data-target></textarea>',
    '<div contenteditable="true"><b data-target>Text</b></div>',
    '<div role="dialog"><p data-target>Text</p></div>',
    '<dialog><p data-target>Text</p></dialog>',
  ])('leaves a paste to %s', (html) => {
    const onFiles = vi.fn()
    renderHook(() => usePastedFiles(onFiles))

    expect(paste(html).defaultPrevented).toBe(false)
    expect(onFiles).not.toHaveBeenCalled()
  })

  it('leaves a paste of no files, and every paste while disabled', () => {
    const onFiles = vi.fn()
    const { rerender } = renderHook(({ on }) => usePastedFiles(onFiles, on), {
      initialProps: { on: true },
    })

    expect(paste('', []).defaultPrevented).toBe(false)
    rerender({ on: false })
    expect(paste('').defaultPrevented).toBe(false)
    expect(onFiles).not.toHaveBeenCalled()
  })
})
