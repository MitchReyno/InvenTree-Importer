import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRetriedImage } from './useRetriedImage'

describe('useRetriedImage', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const loadedAs = (currentSrc: string) => ({ currentTarget: { currentSrc } })

  const picture = (onLoaded?: () => void) =>
    renderHook(({ src }) => useRetriedImage({ src, width: 4, height: 3 }, onLoaded), {
      initialProps: { src: '/crop' },
    })

  it('tries again a little later each time, then says it failed and keeps trying slowly', () => {
    const { result } = picture()

    const failThenWait = (ms: number) => {
      act(() => result.current.handleError())
      const { failed } = result.current
      act(() => void vi.advanceTimersByTime(ms - 1))
      const early = result.current.shown.src
      act(() => void vi.advanceTimersByTime(1))

      return [failed, early, result.current.shown.src]
    }

    expect(failThenWait(2_000)).toEqual([false, '/crop', '/crop?retry=1'])
    expect(failThenWait(4_000)).toEqual([false, '/crop?retry=1', '/crop?retry=2'])
    expect(failThenWait(6_000)).toEqual([false, '/crop?retry=2', '/crop?retry=3'])
    expect(failThenWait(30_000)).toEqual([true, '/crop?retry=3', '/crop?retry=4'])
    expect(result.current.failed).toBe(true)
    act(() => result.current.handleLoad(loadedAs('/crop')))
    expect([result.current.failed, result.current.shown.src]).toEqual([false, '/crop?retry=4'])
  })

  it('keeps the size that loaded when a sharper one fails, without trying again', () => {
    const { result } = picture()
    act(() => result.current.handleLoad(loadedAs('/crop?size=thumb')))
    expect(result.current.shown.src).toBe('/crop')
    act(() => result.current.handleError())

    expect(result.current).toMatchObject({ failed: false, shown: { src: '/crop?size=thumb' } })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts over for another picture', () => {
    const { rerender, result } = picture()
    act(() => result.current.handleError())
    act(() => void vi.advanceTimersByTime(2_000))
    rerender({ src: '/other' })

    expect(result.current.shown.src).toBe('/other')
  })

  it('says when it loaded, and stops trying once it is gone', () => {
    const onLoaded = vi.fn()
    const { result, unmount } = picture(onLoaded)
    act(() => result.current.handleLoad(loadedAs('/crop')))
    expect(onLoaded).toHaveBeenCalledTimes(1)

    act(() => result.current.handleError())
    act(() => result.current.handleError())
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
