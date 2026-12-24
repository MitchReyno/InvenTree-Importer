import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createWriteGate } from '#/lifecycle/write-gate'
import { createServerQueryClient } from '#/queries/client'
import { serverState } from '#/test/server-state'
import { useReadiness } from './useReadiness'

const cache = createServerQueryClient()
afterEach(() => cache.clear())

it('useReadiness reads through the write gate, and only once it is shown', async () => {
  const transport = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }))
  const { rerender } = renderHook(({ on }) => useReadiness(on), {
    initialProps: { on: false },
    wrapper: serverState(cache, { gate: createWriteGate(transport) }),
  })

  expect(transport).not.toHaveBeenCalled()
  rerender({ on: true })
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
  expect(String(transport.mock.calls[0][0])).toMatch(/readiness/)
})
