// Trial only: node:test undoes a test's fake timers and mocks when it ends; Vitest needs asking.
import { afterEach, vi } from 'vitest'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
