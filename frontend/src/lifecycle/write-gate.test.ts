import { expect, test, vi } from 'vitest'
import { HISTORY_HEADER, UPDATE_REQUIRED_HEADER } from '@invimport/contracts'
import { classifyFailure } from '#/operator/command-failure'
import { createWriteGate, HistoryChanged, readsOnly, WritesBlocked } from './write-gate'

const url = (path: string) => new URL(path, 'http://intake.test')

test('reads, and the Records lookup POST, stay allowed once writes are blocked', () => {
  expect(readsOnly('GET', url('/api/v1/batches/b/records'))).toBe(true)
  expect(readsOnly('head', url('/api/v1/readiness'))).toBe(true)
  expect(readsOnly('POST', url('/api/v1/batches/b/records/existing/lookup'))).toBe(true)
  expect(readsOnly('POST', url('/api/v1/batches/b/records/existing/lookup/x'))).toBe(false)
  expect(readsOnly('POST', url('/api/v1/connection-status/check'))).toBe(false)
  expect(readsOnly('PUT', url('/api/v1/agent-settings'))).toBe(false)
  expect(readsOnly('DELETE', url('/api/v1/batches/b'))).toBe(false)
})

test('after update-required the Records lookup POST is refused too; without a database it is not', async () => {
  const lookup = url('/api/v1/batches/b/records/existing/lookup')
  expect(readsOnly('POST', lookup, 'no_database')).toBe(true)
  expect(readsOnly('POST', lookup, 'update_required')).toBe(false)
  expect(readsOnly('GET', url('/api/v1/batches/b/records'), 'update_required')).toBe(true)

  const transport = vi.fn(async () => new Response('{}'))
  const gate = createWriteGate(transport)
  gate.latch('update_required')
  await expect(gate.fetch(lookup, { method: 'POST' })).rejects.toBeInstanceOf(WritesBlocked)
  expect(transport).not.toHaveBeenCalled()
})

test('a latched gate refuses mutating requests at dispatch, for the rest of the page', async () => {
  const transport = vi.fn(async () => new Response('{}'))
  const gate = createWriteGate(transport)
  const listener = vi.fn()
  gate.subscribe(listener)

  await gate.fetch('/api/v1/agents/pause', { method: 'PUT' })
  expect(transport).toHaveBeenCalledOnce()

  gate.latch('update_required')
  gate.latch('update_required')
  expect(listener).toHaveBeenCalledOnce()
  expect(gate.blocked()).toBe('update_required')
  await expect(gate.fetch('/api/v1/agents/pause', { method: 'PUT' })).rejects.toBeInstanceOf(
    WritesBlocked,
  )
  await expect(
    gate.fetch(new Request('http://intake.test/personal-runner/codex', { method: 'POST' })),
  ).rejects.toBeInstanceOf(WritesBlocked)
  expect(transport).toHaveBeenCalledOnce()

  await gate.fetch('/api/v1/header-work')
  expect(transport).toHaveBeenCalledTimes(2)
})

test('a later update-required replaces a no-database latch, and the lookup POST then stops', async () => {
  const lookup = url('/api/v1/batches/b/records/existing/lookup')
  const transport = vi.fn(async () => new Response('{}'))
  const gate = createWriteGate(transport)
  const listener = vi.fn()
  gate.subscribe(listener)

  gate.latch('no_database')
  await gate.fetch(lookup, { method: 'POST' })
  expect(transport).toHaveBeenCalledOnce()

  gate.latch('update_required')
  gate.latch('no_database')
  expect(gate.blocked()).toBe('update_required')
  expect(listener).toHaveBeenCalledTimes(2)
  await expect(gate.fetch(lookup, { method: 'POST' })).rejects.toBeInstanceOf(WritesBlocked)
  expect(transport).toHaveBeenCalledOnce()
})

test('a server refusing this build latches update-required and reports the write as not sent', async () => {
  const refusal = new Response(
    JSON.stringify({
      code: 'update_required',
      message: 'This page is out of date. Reload it before saving changes.',
      recovery: 'refresh',
      correlation_id: 'r1',
    }),
    { status: 409, headers: { [UPDATE_REQUIRED_HEADER]: '1' } },
  )
  const transport = vi.fn(async () => refusal)
  const gate = createWriteGate(transport)
  const listener = vi.fn()
  gate.subscribe(listener)

  const send = gate.fetch('/api/v1/batches/b/capture', { method: 'PATCH' })
  await expect(send).rejects.toEqual(new WritesBlocked('update_required'))
  expect(gate.blocked()).toBe('update_required')
  expect(listener).toHaveBeenCalledOnce()

  await expect(gate.fetch('/api/v1/agents/pause', { method: 'PUT' })).rejects.toBeInstanceOf(
    WritesBlocked,
  )
  expect(transport).toHaveBeenCalledOnce()
})

test('an ordinary refusal leaves the gate open', async () => {
  const transport = vi.fn(async () => new Response('{}', { status: 409 }))
  const gate = createWriteGate(transport)

  const response = await gate.fetch('/api/v1/batches/b/capture', { method: 'PATCH' })
  expect(response.status).toBe(409)
  expect(gate.blocked()).toBeNull()
})

const HISTORY_A = '70000000-0000-4000-8000-00000000000a'
const HISTORY_B = '70000000-0000-4000-8000-00000000000b'

const named = (history: string, init: ResponseInit = {}) =>
  new Response('{}', {
    ...init,
    headers: { ...(init.headers as Record<string, string>), [HISTORY_HEADER]: history },
  })

const sentHistory = (call: unknown[]) =>
  new Headers((call[1] as RequestInit | undefined)?.headers).get(HISTORY_HEADER)

test('every Intake API request names the history the page holds; other origins are not told', async () => {
  const transport = vi.fn<typeof fetch>(async () => named(HISTORY_A))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)

  await gate.fetch('/api/v1/agents/pause', { method: 'PUT', headers: { 'x-other': '1' } })
  await gate.fetch('/api/v1/header-work')
  await gate.fetch('https://elsewhere.test/api/v1/header-work')
  expect(sentHistory(transport.mock.calls[0])).toBe(HISTORY_A)
  expect(new Headers(transport.mock.calls[0][1]?.headers).get('x-other')).toBe('1')
  expect(sentHistory(transport.mock.calls[1])).toBe(HISTORY_A)
  expect(sentHistory(transport.mock.calls[2])).toBeNull()

  const request = new Request(new URL('/api/v1/agents/pause', location.origin), { method: 'PUT' })
  await gate.fetch(request)
  expect((transport.mock.calls[3][0] as Request).headers.get(HISTORY_HEADER)).toBe(HISTORY_A)
})

test('a response from another history is a boundary: nothing sent before it, or until adoption, is used', async () => {
  let release: (response: Response) => void = () => undefined

  const held = new Promise<Response>((resolve) => {
    release = resolve
  })
  const transport = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(held)
    .mockResolvedValueOnce(named(HISTORY_B))
    .mockResolvedValue(named(HISTORY_B))
  const gate = createWriteGate(transport)
  const listener = vi.fn()
  gate.subscribe(listener)
  gate.observeHistory(HISTORY_A)
  listener.mockClear()

  // A save is out when an ordinary read comes back from the restored database.
  const save = gate.fetch('/api/v1/batches/b', { method: 'PATCH' })
  const read = gate.fetch('/api/v1/header-work')
  await expect(read).rejects.toBeInstanceOf(HistoryChanged)
  expect(gate.boundary()).toBe(true)
  expect(gate.blocked()).toBe('history_changed')
  expect(listener).toHaveBeenCalledOnce()

  // Its acknowledgement arrives later, as a success, and is still kept out.
  release(named(HISTORY_A, { status: 200 }))
  const late = await save.catch((error: unknown) => error)
  expect(late).toBeInstanceOf(HistoryChanged)
  expect((late as HistoryChanged).status).toBe(200)
  // Acknowledged on the earlier history: not a refusal, but not applied to this one either.
  expect(classifyFailure(late)).toEqual({ kind: 'rejected', code: 'saved_before_restore' })

  // Until the page adopts the restored history, it sends nothing, reads included.
  await expect(gate.fetch('/api/v1/header-work')).rejects.toBeInstanceOf(HistoryChanged)
  expect(transport).toHaveBeenCalledTimes(2)

  gate.adoptHistory(HISTORY_B)
  expect(gate.epoch()).toBe(1)
  expect(gate.blocked()).toBeNull()
  await gate.fetch('/api/v1/batches/b', { method: 'PATCH' })
  expect(sentHistory(transport.mock.calls[2])).toBe(HISTORY_B)
})

test('a refusal naming another history is a boundary, not update-required', async () => {
  const transport = vi.fn<typeof fetch>(async () =>
    named(HISTORY_B, { status: 409, headers: { [UPDATE_REQUIRED_HEADER]: '1' } }),
  )
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)

  await expect(gate.fetch('/api/v1/batches/b', { method: 'PATCH' })).rejects.toBeInstanceOf(
    HistoryChanged,
  )
  expect(gate.blocked()).toBe('history_changed')
})

test('a head moving backwards is a boundary under the same history, and adopting it remounts', async () => {
  const transport = vi.fn<typeof fetch>(async () => named(HISTORY_A))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)
  gate.markBoundary()
  await expect(gate.fetch('/api/v1/header-work')).rejects.toBeInstanceOf(HistoryChanged)
  gate.adoptHistory(HISTORY_A)
  expect(gate.epoch()).toBe(1)
  await gate.fetch('/api/v1/header-work')
  expect(transport).toHaveBeenCalledOnce()
})

test('a no-database response names no history and starts no boundary', async () => {
  const gate = createWriteGate(vi.fn<typeof fetch>(async () => named('none')))
  await gate.fetch('/api/v1/header-work')
  expect(gate.history()).toBeUndefined()
  expect(gate.boundary()).toBe(false)
})

test('a response from the earlier history arriving after adoption starts no second boundary', async () => {
  let release: (response: Response) => void = () => undefined

  const transport = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        release = resolve
      }),
    )
    .mockResolvedValue(named(HISTORY_B))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)
  const held = gate.fetch('/api/v1/header-work')
  gate.observeHistory(HISTORY_B)
  gate.adoptHistory(HISTORY_B)

  release(named(HISTORY_A))
  await expect(held).rejects.toBeInstanceOf(HistoryChanged)
  expect(gate.boundary()).toBe(false)
  expect(gate.blocked()).toBeNull()
})

test('a body still arriving when the boundary comes never reaches its caller', async () => {
  let finish: () => void = () => undefined

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"saved":'))
      finish = () => {
        controller.enqueue(new TextEncoder().encode('true}'))
        controller.close()
      }
    },
  })
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(body, { headers: { [HISTORY_HEADER]: HISTORY_A } }))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)
  const save = gate.fetch('/api/v1/batches/b', { method: 'PATCH' })
  await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce())
  gate.markBoundary()
  finish()
  await expect(save).rejects.toBeInstanceOf(HistoryChanged)
})

test('a fetch bound to one mount refuses to send once the page adopts another history', async () => {
  let served = HISTORY_A
  const transport = vi.fn<typeof fetch>(async () => named(served))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)
  const earlier = gate.bound()
  await earlier('/api/v1/header-work')

  served = HISTORY_B
  gate.markBoundary()
  gate.adoptHistory(HISTORY_B)
  await expect(earlier('/api/v1/batches/b', { method: 'PATCH' })).rejects.toBeInstanceOf(
    HistoryChanged,
  )
  expect(transport).toHaveBeenCalledOnce()
  await gate.bound()('/api/v1/header-work')
  expect(transport).toHaveBeenCalledTimes(2)
})
