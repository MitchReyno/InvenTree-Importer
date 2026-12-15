import { useQuery } from '@tanstack/react-query'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { serverQueryKey } from '#/queries/scope'
import { snapshots } from '#/queries/snapshots'
import { setDebugMode } from '#/test/debug-mode'
import { fixtureScope, render } from '#/test/render'

import { PageDebugPanel } from './PageDebugPanel'

const batchId = 'b0000000-0000-4000-8000-000000000001'

function RecordsScreen({ read }: { read: () => Promise<string> }) {
  const records = useQuery({
    queryKey: serverQueryKey(fixtureScope, 'records', batchId),
    queryFn: read,
    retry: false,
  })
  // Processing and Settings › Agents hold this read; the panel takes it from the cache.
  useQuery({
    queryKey: serverQueryKey(fixtureScope, 'agent-settings'),
    queryFn: async () => ({ revision: '12' }),
  })

  return (
    <>
      <button type="button" onClick={() => void records.refetch()}>
        Refresh records
      </button>
      <PageDebugPanel route={`${batchId}/review/records`} batchId={batchId} />
    </>
  )
}

afterEach(() => setDebugMode(false))

test('the page panel is absent while debug mode is off', async () => {
  const read = vi.fn(async () => 'records')
  render(<RecordsScreen read={read} />)
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1))

  expect(screen.queryByText(/^Debug ·/)).toBeNull()
})

test('a failed read shows as failed with the age of its data, and opening sends nothing', async () => {
  let fail = false
  const read = vi.fn(async () => {
    if (fail) {
      throw new Error('offline')
    }

    return 'records'
  })
  render(<RecordsScreen read={read} />)
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  fail = true
  fireEvent.click(screen.getByRole('button', { name: 'Refresh records' }))
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2))

  setDebugMode(true)
  fireEvent.click(screen.getByText('Debug · review › records'))

  const panel = screen.getByText('Debug · review › records').closest('details')!
  await waitFor(() => expect(panel).toHaveTextContent(`records/${batchId}failed · data`))
  expect(panel).toHaveTextContent(`Route#${batchId}/review/records`)
  expect(panel).toHaveTextContent(`Batch${batchId}`)
  expect(panel).toHaveTextContent('Agent settings revision12')
  expect(read).toHaveBeenCalledTimes(2)
})

test('names the processing profile from the cached Processing read', async () => {
  function ProcessingScreen() {
    useQuery({
      queryKey: serverQueryKey(fixtureScope, 'processing', batchId),
      queryFn: async () => ({ runner_status: 'native_unverified' }),
    })

    return <PageDebugPanel route={`${batchId}/processing/overview`} batchId={batchId} />
  }

  render(<ProcessingScreen />)
  setDebugMode(true)
  fireEvent.click(await screen.findByText('Debug · processing › overview'))
  const panel = screen.getByText('Debug · processing › overview').closest('details')!

  await waitFor(() => expect(panel).toHaveTextContent('Processing profilenative_unverified'))
})

test('a session storage failure shows only in the debug panel', async () => {
  const failure = vi
    .spyOn(snapshots, 'lastFailure')
    .mockReturnValue('Session storage full; snapshots cleared')
  try {
    render(<PageDebugPanel route={`${batchId}/processing/overview`} batchId={batchId} />)
    setDebugMode(true)
    fireEvent.click(await screen.findByText('Debug · processing › overview'))
    const panel = screen.getByText('Debug · processing › overview').closest('details')!
    expect(panel).toHaveTextContent('Session snapshotsSession storage full; snapshots cleared')
  } finally {
    failure.mockRestore()
  }
})
