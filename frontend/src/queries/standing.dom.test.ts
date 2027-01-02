import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { serverState } from '#/test/server-state'
import { createServerQueryClient } from './client'
import { freshReads } from './fresh-reads'
import { useReadStandings } from './standing'

it('useReadStandings says how each read stands, in order, through a hint and a failure', async () => {
  const cache = createServerQueryClient()

  const read = (key: string, answer: () => Promise<string>) =>
    act(async () => {
      const queryKey = [key]
      const queryFn = freshReads(cache).track(queryKey, answer)
      await cache.fetchQuery({ queryKey, queryFn, retry: false }).catch(() => undefined)
    })

  const { result } = renderHook(() => useReadStandings([['one'], ['two']]), {
    wrapper: serverState(cache),
  })
  expect(result.current).toEqual(['updating', 'updating'])
  await read('one', async () => 'a')
  expect(result.current).toEqual(['current', 'updating'])
  await read('two', () => Promise.reject(new Error('offline')))
  expect(result.current).toEqual(['current', 'unavailable'])

  act(() => freshReads(cache).noteHint())
  expect(result.current).toEqual(['updating', 'unavailable'])
})

it('useReadStandings of no reads is empty', () => {
  const wrapper = serverState(createServerQueryClient())
  expect(renderHook(() => useReadStandings([]), { wrapper }).result.current).toEqual([])
})
