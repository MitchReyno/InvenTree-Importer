import { act } from '@testing-library/react'
import { vi } from 'vitest'

/**
 * The browser's other tabs, on `BroadcastChannel`: a message reaches every other open channel of
 * the same name, never the one that sent it. Delivered at once, so a test sets the order.
 */
export function fakeSessionChannel() {
  const open = new Set<FakeChannel>()
  const sent: unknown[] = []

  class FakeChannel {
    onmessage: ((event: { data: unknown }) => void) | null = null

    constructor(readonly name: string) {
      open.add(this)
    }

    postMessage(data: unknown) {
      sent.push(data)
      for (const channel of open) {
        if (channel !== this && channel.name === this.name) {
          channel.onmessage?.({ data })
        }
      }
    }

    close() {
      open.delete(this)
    }
  }

  vi.stubGlobal('BroadcastChannel', FakeChannel)
  return {
    /** What this page's channels announced, in order. */
    sent,
    /** Another tab announces something. */
    hear(data: unknown) {
      act(() => {
        for (const channel of open) {
          channel.onmessage?.({ data })
        }
      })
    },
    openCount: () => open.size,
  }
}
