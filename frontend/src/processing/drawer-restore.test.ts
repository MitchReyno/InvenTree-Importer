import { describe, expect, it } from 'vitest'
import { createDrawerRestore, type DrawerRestore } from './drawer-restore'

const DRAWER: DrawerRestore = {
  route: 'processing/examine',
  jobId: 'job',
  attemptId: null,
  focusNext: true,
}

describe('createDrawerRestore', () => {
  it('brings a drawer back only through the reload that carried it', () => {
    const store = createDrawerRestore()

    store.set(DRAWER)
    expect(store.peek()).toBeNull()
    store.carry()
    expect(store.peek()).toBe(DRAWER)
    // The old Processing unmounts after the reload carried its drawer.
    store.disarm()
    expect(store.peek()).toBe(DRAWER)
    store.clear()
    expect(store.peek()).toBeNull()
  })

  it('leaves nothing for a later reload when its own never came', () => {
    const store = createDrawerRestore()

    store.set(DRAWER)
    store.disarm()
    store.carry()
    expect(store.peek()).toBeNull()
  })

  it('carries a drawer once', () => {
    const store = createDrawerRestore()

    store.set(DRAWER)
    store.carry()
    store.carry()
    expect(store.peek()).toBeNull()
  })
})
