import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSubsectionId } from '#/navigation/app-route'
import { stubIntersectionObserver } from '#/test/viewport'
import { subsectionHeadingId } from './AgentSubsection'
import { useRegionVisible } from './useRegionVisible'

const ID: AgentSubsectionId = 'providers'

describe('useRegionVisible', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  const region = (active?: AgentSubsectionId) =>
    renderHook(({ ready }) => useRegionVisible(ID, active, ready), {
      initialProps: { ready: false },
    })

  /** Puts the subsection on the page. */
  const show = () => {
    document.body.innerHTML = `<section><h2 id="${subsectionHeadingId(ID)}"></h2></section>`
  }

  it('follows the section around its heading', () => {
    const { observed, scroll } = stubIntersectionObserver()
    show()
    const { result, unmount } = region()

    expect(observed.map(({ element }) => element.tagName)).toEqual(['SECTION'])
    expect(result.current).toBe(false)
    act(() => scroll(true))
    expect(result.current).toBe(true)
    act(() => scroll(false))
    expect(result.current).toBe(false)
    unmount()
    expect(observed).toEqual([])
  })

  it('looks for the section again once the form has loaded', () => {
    const { observed, scroll } = stubIntersectionObserver()
    const { rerender, result } = region()
    expect(observed).toEqual([])
    show()
    rerender({ ready: true })
    act(() => scroll(true))

    expect(result.current).toBe(true)
  })

  it('is visible when the route names it, with none on the page', () => {
    stubIntersectionObserver()

    expect(region(ID).result.current).toBe(true)
  })

  it('goes by the route alone where nothing can be observed', () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    show()

    expect(region().result.current).toBe(true)
    expect(region(ID).result.current).toBe(true)
    expect(region('models').result.current).toBe(false)
  })
})
