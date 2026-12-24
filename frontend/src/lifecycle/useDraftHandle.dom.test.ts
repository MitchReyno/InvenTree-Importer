import { renderHook } from '@testing-library/react'
import { StrictMode, useLayoutEffect } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { clearUnsavedDrafts, hasUnsavedDrafts } from './unsaved-drafts'
import { useDraftHandle } from './useDraftHandle'

describe('useDraftHandle', () => {
  afterEach(clearUnsavedDrafts)

  it('holds a draft while its component is mounted, through a StrictMode replay', () => {
    const { result, unmount } = renderHook(useDraftHandle, { wrapper: StrictMode })

    result.current.set(true)
    expect(hasUnsavedDrafts()).toBe(true)
    result.current.set(false)
    expect(hasUnsavedDrafts()).toBe(false)
    result.current.set(true)
    unmount()
    expect(hasUnsavedDrafts()).toBe(false)
  })

  it('holds a draft that was there before the first effect ran', () => {
    const { unmount } = renderHook(() => {
      const draft = useDraftHandle()
      useLayoutEffect(() => draft.set(true), [draft])
    })

    expect(hasUnsavedDrafts()).toBe(true)
    unmount()
    expect(hasUnsavedDrafts()).toBe(false)
  })

  it('lets a call that outlives the component change nothing', () => {
    const { result, unmount } = renderHook(useDraftHandle)
    const handle = result.current.capture()
    unmount()

    handle?.set(true)
    result.current.set(true)
    expect(handle?.isRetired()).toBe(true)
    expect(hasUnsavedDrafts()).toBe(false)
  })
})
