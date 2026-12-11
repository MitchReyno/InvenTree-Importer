import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

/** A loopback TCP port that was free a moment ago. */
export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  if (!address || typeof address === 'string') {
    throw new Error('free_port_unavailable')
  }
  return address.port
}

/**
 * Reads until `done` accepts the value and returns it. Past the deadline it throws, naming what it
 * waited for and the last value read.
 */
export async function until<T>(
  what: string,
  read: () => T | Promise<T>,
  done: (value: T) => boolean,
  { timeoutMs = 20_000, intervalMs = 30 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (done(value)) {
      return value
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `until_deadline: ${what} not reached in ${timeoutMs} ms; last ${describe(value)}`,
      )
    }
    await delay(intervalMs)
  }
}

function describe(value: unknown) {
  try {
    return JSON.stringify(value)?.slice(0, 500) ?? String(value)
  } catch {
    return String(value)
  }
}
