import { describe, expect, it, vi } from 'vitest'
import { createSavedStatus } from './saved-status'

describe('createSavedStatus', () => {
  it('keeps the status and tells each listener until it leaves', () => {
    const store = createSavedStatus()
    const [first, second] = [vi.fn(), vi.fn()]
    const leave = store.subscribe(first)
    store.subscribe(second)
    const saved = { lastRead: undefined, shownAt: 5 }

    store.set(saved)
    expect(store.get()).toBe(saved)
    expect(store.version()).toBe(1)
    leave()
    store.set(null)
    expect(store.get()).toBeNull()
    expect(store.version()).toBe(2)
    expect([first, second].map((listener) => listener.mock.calls.length)).toEqual([1, 2])
  })
})
