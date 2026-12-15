import { useQuery } from '@tanstack/react-query'
import { act, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'

import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import { fixtureScope, render } from '#/test/render'

import { APPLICATION_FRESH_MS, useApplicationAvailable } from './useApplicationAvailable'

afterEach(() => {
  vi.useRealTimers()
})

function MastheadAndBatch({
  connectionRead,
  scope = fixtureScope,
}: {
  connectionRead: () => Promise<{ ok: boolean }>
  scope?: ServerScope
}) {
  const [inBatch, setInBatch] = useState(false)
  const connection = useQuery({
    queryKey: serverQueryKey(scope, 'header-connection'),
    queryFn: connectionRead,
    retry: false,
  })

  return (
    <div>
      <span data-testid="masthead-status">
        {connection.isError
          ? 'Intake service degraded'
          : connection.isSuccess
            ? 'Connected'
            : 'Checking'}
      </span>
      <button type="button" onClick={() => setInBatch(true)}>
        Open batch
      </button>
      {inBatch && <BatchAvailability />}
    </div>
  )
}

function BatchAvailability() {
  const available = useApplicationAvailable(0, false)
  return <span data-testid="batch-editable">{available ? 'editable' : 'readonly'}</span>
}

test('inbox -> batch -> live-ready invalidation runs the owning connection reader without degrading masthead or adding polls', async () => {
  const cache = createServerQueryClient()
  const connectionRead = vi.fn(async () => ({ ok: true }))
  render(<MastheadAndBatch connectionRead={connectionRead} />, { cache })

  await waitFor(() => expect(screen.getByTestId('masthead-status')).toHaveTextContent('Connected'))
  expect(connectionRead).toHaveBeenCalledTimes(1)

  // Open a batch: mounts useApplicationAvailable without triggering an extra probe.
  act(() => {
    screen.getByRole('button', { name: 'Open batch' }).click()
  })
  expect(screen.getByTestId('batch-editable')).toHaveTextContent('editable')
  expect(connectionRead).toHaveBeenCalledTimes(1)

  // Live-ready invalidation refreshes the owning connection reader cleanly with no missing-queryFn error.
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'header-connection') })
  })
  await waitFor(() => expect(connectionRead).toHaveBeenCalledTimes(2))
  expect(screen.getByTestId('masthead-status')).toHaveTextContent('Connected')
  expect(screen.getByTestId('batch-editable')).toHaveTextContent('editable')

  // A genuine scoped connection failure still degrades the masthead and fences batch editing until recovery.
  connectionRead.mockRejectedValueOnce(new Error('network_down'))
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'header-connection') })
  })
  await waitFor(() =>
    expect(screen.getByTestId('masthead-status')).toHaveTextContent('Intake service degraded'),
  )
  expect(screen.getByTestId('batch-editable')).toHaveTextContent('readonly')

  // Recovery restores both masthead and batch edit availability.
  connectionRead.mockResolvedValueOnce({ ok: true })
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'header-connection') })
  })
  await waitFor(() => expect(screen.getByTestId('masthead-status')).toHaveTextContent('Connected'))
  expect(screen.getByTestId('batch-editable')).toHaveTextContent('editable')
})

test('stale timestamps and scope changes fence editing availability until a fresh scoped read arrives', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const cache = createServerQueryClient()
  const scopeA = fixtureScope
  const scopeB: ServerScope = { ...fixtureScope, targetContextId: 'ctx-2' }
  const readA = vi.fn(async () => ({ ok: true }))

  function ScopedHost({ scope }: { scope: ServerScope }) {
    return (
      <ServerStateProvider scope={scope} client={cache}>
        <BatchAvailability />
      </ServerStateProvider>
    )
  }

  cache.setQueryData(serverQueryKey(scopeA, 'header-connection'), { ok: true })
  const view = render(<ScopedHost scope={scopeA} />, { cache })
  expect(screen.getByTestId('batch-editable')).toHaveTextContent('editable')

  // Advancing past the 60-second freshness window fences editing.
  await act(() => vi.advanceTimersByTimeAsync(APPLICATION_FRESH_MS + 6_000))
  expect(screen.getByTestId('batch-editable')).toHaveTextContent('readonly')

  // Changing scope fences editing even when the old scope had fresh data.
  cache.setQueryData(serverQueryKey(scopeA, 'header-connection'), { ok: true })
  view.rerender(<ScopedHost scope={scopeB} />)
  expect(screen.getByTestId('batch-editable')).toHaveTextContent('readonly')
  expect(readA).toHaveBeenCalledTimes(0)
})
