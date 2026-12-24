import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearUnsavedDrafts,
  createDraftHandle,
  hasUnsavedDrafts,
  markUnsavedDraft,
  subscribeUnsavedDrafts,
} from './unsaved-drafts'

describe('unsaved-drafts', () => {
  afterEach(clearUnsavedDrafts)

  it('holds until every draft is emptied', () => {
    markUnsavedDraft('a', true)
    markUnsavedDraft('b', true)
    markUnsavedDraft('a', false)
    expect(hasUnsavedDrafts()).toBe(true)
    markUnsavedDraft('b', false)
    expect(hasUnsavedDrafts()).toBe(false)
  })

  it('tells its listeners only of a change', () => {
    const listener = vi.fn()
    const leave = subscribeUnsavedDrafts(listener)

    clearUnsavedDrafts()
    markUnsavedDraft('a', false)
    expect(listener).not.toHaveBeenCalled()
    markUnsavedDraft('a', true)
    markUnsavedDraft('a', true)
    expect(listener).toHaveBeenCalledTimes(1)
    clearUnsavedDrafts()
    expect(listener).toHaveBeenCalledTimes(2)
    leave()
    markUnsavedDraft('a', true)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('takes nothing more from an owner that has unmounted', () => {
    const handle = createDraftHandle('a')
    handle.set(true)
    expect(hasUnsavedDrafts()).toBe(true)

    handle.retire()
    expect([handle.isRetired(), hasUnsavedDrafts()]).toEqual([true, false])
    handle.set(true)
    expect(hasUnsavedDrafts()).toBe(false)
    // Its successor holds the same draft; retiring again must not drop it.
    createDraftHandle('a').set(true)
    handle.retire()
    expect(hasUnsavedDrafts()).toBe(true)
  })
})
