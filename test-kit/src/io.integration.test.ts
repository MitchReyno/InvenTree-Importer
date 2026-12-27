import { createServer } from 'node:net'
import { assert, expect, test } from 'vitest'

import { freePort, until } from './io.ts'

test('freePort gives a loopback port a server can then listen on', async (t) => {
  const port = await freePort()
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536)
  const server = createServer()
  t.onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve())
  })
})

test('until returns the first value done accepts', async () => {
  let reads = 0
  const value = await until(
    'the third read',
    () => (reads += 1),
    (count) => count >= 3,
    { intervalMs: 1 },
  )
  assert.strictEqual(value, 3)
})

test('until names what it waited for and the last value at its deadline', async () => {
  await expect(
    until(
      'the batch to settle',
      () => ({ state: 'running' }),
      () => false,
      { timeoutMs: 20, intervalMs: 5 },
    ),
  ).rejects.toMatchObject({
    message: 'until_deadline: the batch to settle not reached in 20 ms; last {"state":"running"}',
  })
})

test('until says a last value JSON cannot carry in words', async () => {
  const cycle: Record<string, unknown> = {}
  cycle.self = cycle
  const missed = (value: unknown) =>
    until(
      'it',
      () => value,
      () => false,
      { timeoutMs: 0, intervalMs: 1 },
    )

  await expect(missed(undefined)).rejects.toThrow(/last undefined$/)
  await expect(missed(cycle)).rejects.toThrow('last [object Object]')
})
