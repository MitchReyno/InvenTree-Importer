import { expect, test, vi } from 'vitest'
import { UPDATE_REQUIRED_HEADER } from '@invimport/contracts'
import { createWriteGate, readsOnly, WritesBlocked } from './write-gate'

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
