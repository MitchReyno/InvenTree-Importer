import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import type { CatalogueCandidatesDto } from '@invimport/contracts'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import type { ServerScope } from '#/queries/scope'
import { deferred } from '#/test/deferred'
import { fixtureScope } from '#/test/render'
import type { CatalogueClient } from './types'
import { freshReads } from '#/queries/fresh-reads'
import { CATALOGUE_CHECK_MS } from './check'
import { useCatalogue } from './useCatalogue'

afterEach(() => {
  vi.useRealTimers()
})

function makeWrapper(scope: ServerScope = fixtureScope, client = createServerQueryClient()) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={scope} client={client}>
        {children}
      </ServerStateProvider>
    )
  }
}

function candidatesResponse(targetContextId: string, name: string): CatalogueCandidatesDto {
  return {
    model: 'location',
    target_context_id: targetContextId,
    candidates: [
      {
        kind: 'location',
        pk: '11',
        name,
        description: '',
        path: `Bench/${name}`,
        parent_pk: null,
        structural: false,
      },
    ],
    coverage: { loaded: 1, total: 1, truncated: false },
  }
}

test('a picker search passes its abort signal to the catalogue client', async () => {
  const search = vi.fn<CatalogueClient['search']>(
    (_batch, _model, _query, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
  )
  const client = { search, candidates: vi.fn() } as unknown as CatalogueClient
  const { result } = renderHook(() => useCatalogue(client, 'batch', 'location', false), {
    wrapper: makeWrapper(),
  })
  const controller = new AbortController()
  const reason = new Error('search_superseded')

  const pending = result.current.search('Drawer', controller.signal)
  controller.abort(reason)

  expect(search).toHaveBeenCalledWith('batch', 'location', 'Drawer', controller.signal)
  await expect(pending).rejects.toBe(reason)
})

test('fresh reopen reuses cache and stale reopen refreshes after the freshness window', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const candidates = vi.fn<CatalogueClient['candidates']>(async () =>
    candidatesResponse(fixtureScope.targetContextId, 'Drawer 4'),
  )
  const client = { candidates, search: vi.fn() } as unknown as CatalogueClient
  const { result } = renderHook(() => useCatalogue(client, 'batch-1', 'location', true), {
    wrapper: makeWrapper(),
  })

  expect(result.current.status).toBe('idle')
  expect(candidates).toHaveBeenCalledTimes(0)

  act(() => result.current.onMenuOpen())
  await waitFor(() => expect(result.current.status).toBe('ready'))
  expect(candidates).toHaveBeenCalledTimes(1)

  act(() => result.current.onMenuClose())
  act(() => result.current.onMenuOpen())
  await act(() => vi.advanceTimersByTimeAsync(1000))
  expect(candidates).toHaveBeenCalledTimes(1)

  act(() => result.current.onMenuClose())
  await act(() => vi.advanceTimersByTimeAsync(5 * 60_000 + 1000))
  expect(candidates).toHaveBeenCalledTimes(1)

  act(() => result.current.onMenuOpen())
  await waitFor(() => expect(candidates).toHaveBeenCalledTimes(2))
  expect(result.current.status).toBe('ready')
})

test('closing while in-flight populates cache and retrying after failure refetches on reopen', async () => {
  const first = deferred<CatalogueCandidatesDto>()
  const candidates = vi
    .fn<CatalogueClient['candidates']>()
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(new Error('temporary_failure'))
    .mockResolvedValueOnce(candidatesResponse(fixtureScope.targetContextId, 'Drawer 5'))
  const client = { candidates, search: vi.fn() } as unknown as CatalogueClient
  const queryClient = createServerQueryClient()

  const { result } = renderHook(() => useCatalogue(client, 'batch-1', 'location', true), {
    wrapper: makeWrapper(fixtureScope, queryClient),
  })

  act(() => result.current.onMenuOpen())
  expect(candidates).toHaveBeenCalledTimes(1)
  expect(result.current.status).toBe('loading')

  act(() => result.current.onMenuClose())
  await act(async () => {
    first.resolve(candidatesResponse(fixtureScope.targetContextId, 'Drawer 4'))
    await first.promise
  })
  await waitFor(() => expect(result.current.candidates).toHaveLength(1))
  act(() => result.current.onMenuOpen())
  expect(candidates).toHaveBeenCalledTimes(1)

  const { result: failing } = renderHook(() => useCatalogue(client, 'batch-2', 'location', true), {
    wrapper: makeWrapper(fixtureScope, queryClient),
  })
  act(() => failing.current.onMenuOpen())
  await waitFor(() => expect(failing.current.status).toBe('unavailable'))
  expect(candidates).toHaveBeenCalledTimes(2)

  act(() => failing.current.onMenuClose())
  act(() => failing.current.onMenuOpen())
  await waitFor(() => expect(failing.current.status).toBe('ready'))
  expect(candidates).toHaveBeenCalledTimes(3)
  expect(failing.current.candidates[0]?.name).toBe('Drawer 5')
})

test('changing scope resets open demand and drops delayed responses from the former scope', async () => {
  const firstScopeResponse = deferred<CatalogueCandidatesDto>()
  const secondScope: ServerScope = { ...fixtureScope, targetContextId: 'target-ctx-2' }
  const candidates = vi
    .fn<CatalogueClient['candidates']>()
    .mockReturnValueOnce(firstScopeResponse.promise)
    .mockResolvedValueOnce(candidatesResponse(secondScope.targetContextId, 'Shelf B'))
  const client = { candidates, search: vi.fn() } as unknown as CatalogueClient
  const queryClient = createServerQueryClient()
  let activeScope = fixtureScope

  function DynamicWrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={activeScope} client={queryClient}>
        {children}
      </ServerStateProvider>
    )
  }

  const { result, rerender } = renderHook(() => useCatalogue(client, 'batch-1', 'location', true), {
    wrapper: DynamicWrapper,
  })

  act(() => result.current.onMenuOpen())
  expect(candidates).toHaveBeenCalledTimes(1)

  activeScope = secondScope
  rerender()
  expect(result.current.status).toBe('idle')
  expect(result.current.candidates).toEqual([])
  expect(candidates).toHaveBeenCalledTimes(1)

  await act(async () => {
    firstScopeResponse.resolve(candidatesResponse(fixtureScope.targetContextId, 'Shelf A'))
    await firstScopeResponse.promise
  })
  expect(result.current.status).toBe('idle')
  expect(result.current.candidates).toEqual([])

  act(() => result.current.onMenuOpen())
  await waitFor(() => expect(result.current.status).toBe('ready'))
  expect(candidates).toHaveBeenCalledTimes(2)
  expect(result.current.candidates[0]?.name).toBe('Shelf B')
})

test('an open menu’s records are read again each minute, and say when a change may have moved them', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const candidates = vi.fn<CatalogueClient['candidates']>(async () =>
    candidatesResponse(fixtureScope.targetContextId, 'Drawer 4'),
  )
  const client = { candidates, search: vi.fn() } as unknown as CatalogueClient
  const cache = createServerQueryClient()
  const { result } = renderHook(() => useCatalogue(client, 'batch-1', 'location', true), {
    wrapper: makeWrapper(fixtureScope, cache),
  })
  expect(result.current.check).toBeUndefined()
  act(() => result.current.onMenuOpen())
  await waitFor(() => expect(result.current.check?.standing).toBe('current'))
  const first = result.current.check!.at

  await act(() => vi.advanceTimersByTimeAsync(CATALOGUE_CHECK_MS))
  await waitFor(() => expect(result.current.check!.at).toBeGreaterThan(first))
  expect(candidates).toHaveBeenCalledTimes(2)

  act(() => freshReads(cache).noteHint())
  expect(result.current.check?.standing).toBe('updating')
  candidates.mockRejectedValue(new Error('offline'))
  await act(() => cache.invalidateQueries())
  await waitFor(() => expect(result.current.check?.standing).toBe('unavailable'))
  expect(result.current.candidates).toHaveLength(1)

  act(() => result.current.onMenuClose())
  const reads = candidates.mock.calls.length
  await act(() => vi.advanceTimersByTimeAsync(5 * CATALOGUE_CHECK_MS))
  expect(candidates).toHaveBeenCalledTimes(reads)
  expect(result.current.check).toBeUndefined()
})
