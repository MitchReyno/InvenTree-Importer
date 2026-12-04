import { expect, test, vi } from 'vitest'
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
