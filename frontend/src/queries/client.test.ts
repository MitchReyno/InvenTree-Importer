import { expect, it, vi } from 'vitest'
import { createServerQueryClient } from './client'

it('createServerQueryClient neither retries a read nor serves a stale one', async () => {
  const client = createServerQueryClient()
  const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('read')

  const fetch = () => client.fetchQuery({ queryKey: ['batch'], queryFn: read })

  await expect(fetch()).rejects.toThrow('offline')
  expect(read).toHaveBeenCalledTimes(1)
  await fetch()
  await fetch()
  expect(read).toHaveBeenCalledTimes(3)
  // Live updates, not the window, say when to read again.
  expect(client.getDefaultOptions()).toMatchObject({
    queries: { refetchOnWindowFocus: false, refetchOnReconnect: false, networkMode: 'always' },
    mutations: { retry: false },
  })
  client.clear()
})
