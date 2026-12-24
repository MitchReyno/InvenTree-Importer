import { render, screen } from '@testing-library/react'
import { QueryClient, useQueryClient } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { useServerScope, WriteGateContext } from '#/context'
import { createWriteGate } from '#/lifecycle/write-gate'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import { snapshots } from '#/queries/snapshots'
import { fixtureScope } from '#/test/render'
import { ServerStateProvider } from './ServerStateProvider'

afterEach(() => vi.restoreAllMocks())

function Shown({ onClient }: { onClient?: (client: QueryClient) => void }) {
  const client = useQueryClient()
  onClient?.(client)

  return <p>{useServerScope().actorId}</p>
}

test('children read through the given client, in the given scope', () => {
  const client = createServerQueryClient()
  const onClient = vi.fn()
  render(
    <ServerStateProvider scope={fixtureScope} client={client}>
      <Shown onClient={onClient} />
    </ServerStateProvider>,
  )
  expect(screen.getByText(fixtureScope.actorId)).toBeVisible()
  expect(onClient).toHaveBeenLastCalledWith(client)
})

test('with none given it keeps one client of its own', () => {
  const clients = new Set<QueryClient>()
  const page = (
    <ServerStateProvider scope={fixtureScope}>
      <Shown onClient={(client) => clients.add(client)} />
    </ServerStateProvider>
  )
  render(page).rerender(page)
  expect(clients.size).toBe(1)
})

test('what was read goes when the provider does', () => {
  const client = createServerQueryClient()
  const key = serverQueryKey(fixtureScope, 'capture', 'batch')
  const view = render(
    <ServerStateProvider scope={fixtureScope} client={client}>
      <Shown />
    </ServerStateProvider>,
  )
  client.setQueryData(key, 'Private facts')
  view.rerender(<p>Signed out</p>)
  expect(client.getQueryData(key)).toBeUndefined()
})

test('a scope that starts drops the others’ snapshots, and one that ends its waiting writes', () => {
  const prune = vi.spyOn(snapshots, 'prune')
  const drop = vi.spyOn(snapshots, 'dropPendingWrites')
  const client = createServerQueryClient()

  const page = (scope?: ServerScope) => (
    <ServerStateProvider scope={scope} client={client}>
      <p>Batches</p>
    </ServerStateProvider>
  )

  const view = render(page())
  expect(prune).not.toHaveBeenCalled()
  view.rerender(page(fixtureScope))
  expect(prune.mock.calls).toEqual([[fixtureScope]])
  expect(drop).not.toHaveBeenCalled()
  const next = { ...fixtureScope, actorId: '50000000-0000-4000-8000-000000000099' }
  view.rerender(page(next))
  expect(drop.mock.calls).toEqual([[fixtureScope]])
  expect(prune).toHaveBeenLastCalledWith(next)
})

test('snapshots are cleared at once when the database’s history changes', () => {
  const clear = vi.spyOn(snapshots, 'clear')
  const gate = createWriteGate()
  let boundary = false
  vi.spyOn(gate, 'boundary').mockImplementation(() => boundary)

  let changed = () => undefined as void

  vi.spyOn(gate, 'subscribe').mockImplementation((listener) => {
    changed = listener

    return () => undefined
  })
  render(
    <WriteGateContext.Provider value={gate}>
      <ServerStateProvider scope={fixtureScope}>
        <p>Batches</p>
      </ServerStateProvider>
    </WriteGateContext.Provider>,
  )
  changed()
  expect(clear).not.toHaveBeenCalled()
  boundary = true
  changed()
  expect(clear).toHaveBeenCalledOnce()
})
