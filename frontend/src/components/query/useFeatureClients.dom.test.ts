import { renderHook } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { BootstrapDto } from '@invimport/contracts'
import { bootstrapReply } from '@invimport/contracts/testing'
import { createWriteGate, HistoryChanged } from '#/lifecycle/write-gate'
import { fixtureHistory } from '#/test/render'
import { useFeatureClients } from './useFeatureClients'

function mount(bootstrap: BootstrapDto | undefined) {
  const transport = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('Failed to fetch')))
  const writeGate = createWriteGate(transport)
  writeGate.observeHistory(fixtureHistory)
  const initialProps = {
    bootstrap,
    history: fixtureHistory as string | undefined,
    historyEpoch: writeGate.epoch(),
    writeGate,
  }
  const hook = renderHook((props: typeof initialProps) => useFeatureClients(props), {
    initialProps,
  })
  return { ...hook, initialProps, transport, writeGate }
}

test('without a token there is no client to send through, and no scope before bootstrap', () => {
  const none = mount(undefined).result.current
  expect(none.scope).toBeUndefined()
  expect([none.client, none.agents, none.manual, none.header]).toEqual([null, null, null, null])
  expect(Object.values(none.apiClients).every((client) => client === undefined)).toBe(true)
})

test('a configured bootstrap gives every feature its client, and media only where it is enabled', () => {
  const plain = mount(bootstrapReply()).result.current
  expect(plain.scope).toEqual({
    origin: location.origin,
    actorId: bootstrapReply().actor_id,
    targetId: bootstrapReply().target_id,
    targetContextId: bootstrapReply().target_context_id,
    historyId: fixtureHistory,
  })
  const features = {
    agents: expect.any(Object),
    attention: expect.any(Object),
    batchDefaults: expect.any(Object),
    catalogue: expect.any(Object),
    operator: expect.any(Object),
    processing: expect.any(Object),
    records: expect.any(Object),
  }
  expect(plain).toMatchObject({
    client: { read: expect.any(Function), listIdentities: expect.any(Function) },
    agents: expect.any(Object),
    manual: expect.any(Object),
    header: expect.any(Object),
  })
  expect(plain.apiClients).toEqual({ ...features, media: undefined })

  const withMedia = mount(bootstrapReply({ media_enabled: true })).result.current
  expect(withMedia.apiClients).toEqual({ ...features, media: expect.any(Object) })
})

test('clients are kept while nothing changes, and those of an earlier history can no longer send', async () => {
  const { result, rerender, initialProps, transport, writeGate } = mount(bootstrapReply())
  const earlier = result.current
  rerender({ ...initialProps })
  expect(result.current.apiClients).toBe(earlier.apiClients)
  expect(result.current.client).toBe(earlier.client)

  writeGate.adoptHistory(fixtureHistory)
  rerender({ ...initialProps, historyEpoch: writeGate.epoch() })
  expect(result.current.apiClients).not.toBe(earlier.apiClients)

  await expect(earlier.client!.read('10000000-0000-4000-8000-000000000001')).rejects.toBeInstanceOf(
    HistoryChanged,
  )
  expect(transport).not.toHaveBeenCalled()
  await expect(
    result.current.client!.read('10000000-0000-4000-8000-000000000001'),
  ).rejects.not.toBeInstanceOf(HistoryChanged)
  expect(transport).toHaveBeenCalledOnce()
})
