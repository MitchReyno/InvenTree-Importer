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

test('the scope names the operator, InvenTree and the history the page works on', () => {
  const { scope } = mount(bootstrapReply()).result.current
  expect(scope).toEqual({
    origin: location.origin,
    actorId: bootstrapReply().actor_id,
    targetId: bootstrapReply().target_id,
    targetContextId: bootstrapReply().target_context_id,
    historyId: fixtureHistory,
  })
})

test.each([false, true])(
  'every feature has a client for its own reads, and media only where it is enabled (%s)',
  async (mediaEnabled) => {
    const { result, transport } = mount(bootstrapReply({ media_enabled: mediaEnabled }))
    const { client, agents, manual, header, apiClients } = result.current
    const id = '10000000-0000-4000-8000-000000000001'
    const batch = `/api/v1/batches/${id}`
    const reads: [string, () => Promise<unknown>][] = [
      // The inbox's list replaces Capture's.
      ['/api/v1/inbox', () => client!.list()],
      ['/api/v1/inbox/identities', () => client!.listIdentities()],
      [batch, () => client!.read(id)],
      ['/api/v1/agent-settings', () => agents!.settings()],
      [`${batch}/manual`, () => manual!.workspace(id)],
      ['/api/v1/connection-status', () => header!.connection()],
      ['/api/v1/agent-settings', () => apiClients.agents!.settings()],
      [`${batch}/attention`, () => apiClients.attention!.read(id)],
      ['/api/v1/batch-defaults', () => apiClients.batchDefaults!.read()],
      [
        `${batch}/catalogue/category`,
        () => apiClients.catalogue!.search(id, 'category', 'resistor'),
      ],
      [`${batch}/operator-review`, () => apiClients.operator!.read(id)],
      [`${batch}/processing`, () => apiClients.processing!.read(id)],
      [`${batch}/records`, () => apiClients.records!.read(id)],
    ]
    if (mediaEnabled) {
      reads.push([`${batch}/media`, () => apiClients.media!.snapshot(id)])
    } else {
      expect(apiClients.media).toBeUndefined()
    }

    for (const [path, read] of reads) {
      transport.mockClear()
      await expect(read(), path).rejects.toThrow()
      expect(
        transport.mock.calls.map(([input]) => new URL(new Request(input).url).pathname),
      ).toEqual([path])
    }
  },
)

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
