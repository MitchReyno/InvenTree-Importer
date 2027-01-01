import { createElement, type ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type {
  ConnectionStatusDto,
  HeaderWorkDto,
  InventoryCredentialDto,
} from '@invimport/contracts'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import type { ServerScope } from '#/queries/scope'
import { deferred } from '#/test/deferred'
import { headerRead } from '#/test/header-work'
import type { HeaderClient } from './types'
import { useHeaderObservations } from './useHeaderObservations'

const scope: ServerScope = {
  origin: 'http://localhost:3000',
  actorId: '50000000-0000-4000-8000-000000000005',
  targetId: 'a0000000-0000-4000-8000-00000000000a',
  targetContextId: '60000000-0000-4000-8000-000000000006',
}
const ids = {
  actor_id: scope.actorId,
  target_id: scope.targetId,
  target_context_id: scope.targetContextId,
}

const connection = (target: Partial<ConnectionStatusDto['target']> = {}): ConnectionStatusDto => ({
  ...ids,
  target: {
    state: 'reachable',
    freshness: 'fresh',
    observed_at: new Date().toISOString(),
    failure_code: null,
    navigation_url: null,
    label: 'Bench target',
    kind: 'configured',
    ...target,
  },
})

const work: HeaderWorkDto = headerRead({
  ...ids,
  observed_at: '2026-11-06T09:00:00.000Z',
  work: [],
  active_sessions: [],
  paused_batches: [],
  paused_truncated: false,
  work_truncated: false,
  sessions_truncated: false,
  batch_steps: [],
})
const saved: InventoryCredentialDto = {
  credential_source: 'saved',
  credential_saved_at: '2026-11-06T09:00:00.000Z',
}

async function show(overrides: Partial<HeaderClient> = {}, batchId?: string) {
  const client = {
    connection: vi.fn(async () => connection()),
    checkConnection: vi.fn(async () => connection({ label: 'Checked' })),
    work: vi.fn(async () => work),
    replaceInventoryCredential: vi.fn(async () => saved),
    revertInventoryCredential: vi.fn(async () => ({
      credential_source: 'environment' as const,
      credential_saved_at: null,
    })),
    ...overrides,
  }
  const cache = createServerQueryClient()

  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(ServerStateProvider, { scope, client: cache, children })

  const { result } = renderHook(() => useHeaderObservations(client, batchId), { wrapper })
  await waitFor(() => expect(result.current.connection.isFetching).toBe(false))

  return { client, result }
}

test('the connection and the open batch’s work are read once', async () => {
  const { client, result } = await show({}, 'batch')
  expect(result.current.target?.label).toBe('Bench target')
  expect(result.current.scopedUnavailable).toBe(false)
  expect(client.work).toHaveBeenCalledExactlyOnceWith({ batch_id: 'batch' })
  expect(client.checkConnection).not.toHaveBeenCalled()
})

test('a read from another scope is refused', async () => {
  const other = { ...connection(), actor_id: '50000000-0000-4000-8000-000000000099' }
  const { result } = await show({ connection: async () => other })
  await waitFor(() => expect(result.current.scopedUnavailable).toBe(true), { timeout: 5000 })
  expect(result.current.target).toBeUndefined()
})

test('a check replaces the connection shown', async () => {
  const { result } = await show()
  await act(() => result.current.check.mutateAsync())
  await waitFor(() => expect(result.current.target?.label).toBe('Checked'))
})

test('a new token’s source shows at once, and the connection is read again', async () => {
  const { client, result } = await show()
  expect(result.current.credential).toBeUndefined()
  const reads = vi.mocked(client.connection).mock.calls.length
  await act(async () => {
    await result.current.replaceToken('secret-token')
  })
  expect(client.replaceInventoryCredential).toHaveBeenCalledExactlyOnceWith({
    token: 'secret-token',
  })
  expect(result.current.credential).toEqual(saved)
  await waitFor(() => expect(vi.mocked(client.connection).mock.calls.length).toBe(reads + 1))
})

test('going back to the environment’s token says so', async () => {
  const { result } = await show()
  await act(async () => {
    await result.current.revertToken()
  })
  expect(result.current.credential?.credential_source).toBe('environment')
})

test('a refused token changes nothing, but the connection is still read again', async () => {
  const replaceInventoryCredential = vi.fn(async () => {
    throw new Error('refused')
  })
  const { client, result } = await show({ replaceInventoryCredential })
  const reads = vi.mocked(client.connection).mock.calls.length
  await act(async () => {
    await expect(result.current.replaceToken('secret-token')).rejects.toThrow('refused')
  })
  expect(result.current.credential).toBeUndefined()
  await waitFor(() => expect(vi.mocked(client.connection).mock.calls.length).toBe(reads + 1))
})

test('a check sent before a token was replaced never describes the new one', async () => {
  const checking = deferred<ConnectionStatusDto>()
  const { result } = await show({ checkConnection: () => checking.promise })
  let check: Promise<unknown> = Promise.resolve()
  act(() => {
    check = result.current.check.mutateAsync()
  })
  await act(async () => {
    await result.current.replaceToken('secret-token')
  })
  await act(async () => {
    checking.resolve(connection({ label: 'Old token’s check' }))
    await check
  })
  expect(result.current.target?.label).toBe('Bench target')
})
