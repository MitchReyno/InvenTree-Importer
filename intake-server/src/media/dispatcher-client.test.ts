import { manualClock, useClock } from '#test/support/clocks.ts'
import { deferred } from '@invimport/test-kit'
import { assert, expect, test, describe, onTestFinished } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { Socket } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createDecoderDispatcher } from './decoder-dispatcher.ts'
import {
  DecoderDispatcherBusyError,
  requestDecode,
  reserveDispatcher,
} from './dispatcher-client.ts'
import { MEDIA_LIMITS } from '@invimport/media-decoder/protocol'

describe('dispatcher-client', () => {
  const image = `sha256:${'a'.repeat(64)}`
  const pinnedImagePattern = /^sha256:[0-9a-f]{64}$/

  /** Real-time watchdog so a paused-clock I/O stall fails promptly instead of waiting 60 s. */
  async function withWatchdog<T>(promise: Promise<T>, label: string, ms = 5_000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms)
          timer.unref()
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  /** Wait until `requestDecode` has finished its I/O turn and scheduled its retry sleep at `at`. */
  async function waitForRetryAt(
    time: ReturnType<typeof manualClock>,
    at: number,
    pending: Promise<unknown>,
  ) {
    let settled: { kind: 'resolved' } | { kind: 'rejected'; error: unknown } | undefined
    void pending.then(
      () => {
        settled = { kind: 'resolved' }
      },
      (error: unknown) => {
        settled = { kind: 'rejected', error }
      },
    )
    for (let attempt = 0; attempt < 2_000; attempt += 1) {
      if (settled) {
        if (settled.kind === 'rejected') {
          throw settled.error
        }
        throw new Error(`request resolved before retry timer at ${at}`)
      }
      if (time.pendingTimers().some((timer) => timer.at === at && !timer.unref)) {
        return
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    throw new Error(
      `expected retry timer at ${at}, pending=${JSON.stringify(time.pendingTimers())}`,
    )
  }

  /**
   * Awaits `pending` while `manualClock` is paused, failing immediately if any retry timer
   * (`unref: false`) is scheduled instead of letting Vitest wait out its 60 s case timeout.
   */
  async function settleWithoutRetry<T>(
    time: ReturnType<typeof manualClock>,
    pending: Promise<T>,
  ): Promise<T> {
    const baselineRetries = time.pendingTimers().filter((timer) => !timer.unref).length
    let outcome: { kind: 'resolved'; value: T } | { kind: 'rejected'; error: unknown } | undefined
    void pending.then(
      (value) => {
        outcome = { kind: 'resolved', value }
      },
      (error: unknown) => {
        outcome = { kind: 'rejected', error }
      },
    )
    for (let attempt = 0; attempt < 2_000; attempt += 1) {
      if (outcome) {
        if (outcome.kind === 'rejected') {
          throw outcome.error
        }
        return outcome.value
      }
      const retries = time.pendingTimers().filter((timer) => !timer.unref)
      if (retries.length > baselineRetries) {
        throw new Error(`unexpected retry timer scheduled at ${retries[retries.length - 1]!.at}`)
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    throw new Error(`request did not settle; pending=${JSON.stringify(time.pendingTimers())}`)
  }

  /**
   * A dispatcher on a private socket that refuses invalid images like `decoder-dispatcher.ts:83-91`
   * and answers 503 for its first `busy` requests like `decoder-dispatcher.ts:156-158`.
   */
  async function dispatcher(busy: number) {
    const root = await mkdtemp(join(tmpdir(), 'dispatch-'))
    const socket = join(root, 'worker.sock')
    let requests = 0
    const server: Server = createServer((req, res) => {
      const requested = req.headers['x-decoder-image']
      if (
        req.method !== 'POST' ||
        req.url !== '/decode' ||
        typeof requested !== 'string' ||
        !pinnedImagePattern.test(requested) ||
        requested !== image
      ) {
        req.resume()
        res.writeHead(403, { connection: 'close' }).end()
        return
      }
      requests += 1
      req.resume()
      req.on('end', () => {
        if (requests <= busy) {
          res.writeHead(503, { connection: 'close' }).end()
          return
        }
        const body = Buffer.from('decoded')
        res.writeHead(200, { 'content-length': body.length }).end(body)
      })
    })
    onTestFinished(async () => {
      server.closeAllConnections()
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve))
      }
      await rm(root, { recursive: true, force: true })
    })
    await new Promise<void>((resolve) => server.listen(socket, resolve))
    return {
      socket,
      requests: () => requests,
    }
  }

  test('a request waits while another decode holds the dispatcher, then runs', async (t) => {
    const time = manualClock(0)
    useClock(t, time.clock)
    const held = await dispatcher(2)
    const pending = requestDecode(held.socket, image, Buffer.from('packet'), 5_000)
    await waitForRetryAt(time, 500, pending)
    assert.strictEqual(held.requests(), 1)
    // A wall-clock jump forward must not cut the monotonic busy-wait deadline short.
    time.stepWall(60_000)
    time.advance(500)
    await waitForRetryAt(time, 1_000, pending)
    assert.strictEqual(held.requests(), 2)
    time.advance(500)
    const output = await settleWithoutRetry(time, pending)
    assert.strictEqual(output.toString(), 'decoded')
    assert.strictEqual(held.requests(), 3)
    assert.strictEqual(time.nextAt(), undefined)
  })

  test('a dispatcher busy past the wait fails as busy, so the caller knows nothing ran', async (t) => {
    const time = manualClock(0)
    useClock(t, time.clock)
    const held = await dispatcher(Number.POSITIVE_INFINITY)
    const pending = requestDecode(held.socket, image, Buffer.from('packet'), 200)
    await waitForRetryAt(time, 500, pending)
    assert.strictEqual(held.requests(), 1)
    // A wall-clock rollback must not extend the monotonic deadline past 200 ms.
    time.stepWall(-60_000)
    time.advance(500)
    await expect(settleWithoutRetry(time, pending)).rejects.toThrow(DecoderDispatcherBusyError)
    assert.strictEqual(held.requests(), 2)
    assert.strictEqual(time.nextAt(), undefined)
  })

  /** A real single-slot dispatcher with barrier-controlled launch execution. */
  async function singleSlotDispatcher() {
    const root = await mkdtemp(join(tmpdir(), 'dispatch-'))
    const socket = join(root, 'worker.sock')
    const ran: string[] = []
    let taken = deferred<void>()
    let release = deferred<void>()
    const server = createDecoderDispatcher(image, 1, async (_pinned, packet) => {
      const currentRelease = release
      taken.resolve()
      await currentRelease.promise
      ran.push(packet.toString())
      return Buffer.from('decoded')
    })
    onTestFinished(async () => {
      release.resolve()
      server.closeAllConnections()
      if (server.listening) {
        await server.drain()
      }
      await rm(root, { recursive: true, force: true })
    })
    await new Promise<void>((resolve) => server.listen(socket, resolve))
    return {
      socket,
      ran,
      waitForSlotTaken: async (pending: Promise<unknown>, time: ReturnType<typeof manualClock>) => {
        let takenYet = false
        let outcome: { kind: 'resolved' } | { kind: 'rejected'; error: unknown } | undefined
        void taken.promise.then(() => {
          takenYet = true
        })
        void pending.then(
          () => {
            outcome = { kind: 'resolved' }
          },
          (error: unknown) => {
            outcome = { kind: 'rejected', error }
          },
        )
        for (let attempt = 0; attempt < 2_000; attempt += 1) {
          if (takenYet) {
            return
          }
          if (outcome) {
            if (outcome.kind === 'rejected') {
              throw outcome.error
            }
            throw new Error('request resolved before taking the dispatcher slot')
          }
          const unexpectedRetry = time.pendingTimers().find((timer) => !timer.unref)
          if (unexpectedRetry) {
            throw new Error(`unexpected retry timer scheduled at ${unexpectedRetry.at}`)
          }
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
        throw new Error('dispatcher slot was not taken in time')
      },
      releaseSlot: () => {
        const current = release
        taken = deferred<void>()
        release = deferred<void>()
        current.resolve()
      },
    }
  }

  test('an upload decode waits for a render holding the slot, and a render asks once', async (t) => {
    const time = manualClock(0)
    useClock(t, time.clock)
    const dispatch = await singleSlotDispatcher()
    // A render holds the slot; the upload decode behind it waits and then runs.
    const render = requestDecode(dispatch.socket, image, Buffer.from('render'), 0)
    await dispatch.waitForSlotTaken(render, time)
    const upload = requestDecode(dispatch.socket, image, Buffer.from('upload'))
    await waitForRetryAt(time, 500, upload)
    dispatch.releaseSlot()
    assert.strictEqual((await settleWithoutRetry(time, render)).toString(), 'decoded')
    time.advance(500)
    await dispatch.waitForSlotTaken(upload, time)
    dispatch.releaseSlot()
    assert.strictEqual((await settleWithoutRetry(time, upload)).toString(), 'decoded')

    // An upload decode holds the slot; a render asks once and is told it is busy.
    const holding = requestDecode(dispatch.socket, image, Buffer.from('upload 2'))
    await dispatch.waitForSlotTaken(holding, time)
    const busyRender = requestDecode(dispatch.socket, image, Buffer.from('render 2'), 0)
    await expect(settleWithoutRetry(time, busyRender)).rejects.toThrow(DecoderDispatcherBusyError)
    dispatch.releaseSlot()
    await settleWithoutRetry(time, holding)
    assert.deepEqual(dispatch.ran, ['render', 'upload', 'upload 2'])
    assert.strictEqual(time.nextAt(), undefined)
  })

  test('a stalled decode response aborts on the monotonic timeout and reserve clears its timers', async (t) => {
    const time = manualClock(0)
    useClock(t, time.clock)
    const root = await mkdtemp(join(tmpdir(), 'dispatch-'))
    const socket = join(root, 'worker.sock')
    const token = '00000000-0000-4000-8000-000000000001'
    // Bind lease state per socket and clear on close, matching decoder-dispatcher.ts:51,93,121-126.
    const leases = new Map<Socket, { token: string; state: 'reserved' | 'active' | 'running' }>()
    const bodyConsumed = deferred<void>()
    // Enforces image + per-socket /reserve -> /activate -> /decode token checks like
    // decoder-dispatcher.ts:83-164 and content-length framing like decoder-dispatcher.ts:32, then
    // stalls mid-body after the client drains 1 MiB (exceeding the Unix socket buffer so drain
    // proves headers arrived and the body loop is active) by withholding the final byte.
    const server: Server = createServer((req, res) => {
      const requested = req.headers['x-decoder-image']
      if (
        req.method !== 'POST' ||
        typeof requested !== 'string' ||
        !pinnedImagePattern.test(requested) ||
        requested !== image
      ) {
        req.resume()
        res.writeHead(403, { connection: 'close' }).end()
        return
      }
      let requestBytes = 0
      req.on('data', (chunk: Buffer) => {
        requestBytes += chunk.length
      })
      req.on('end', () => {
        const connection = req.socket
        const lease = leases.get(connection)
        const emptyBody =
          requestBytes === 0 &&
          (req.headers['content-length'] === undefined || req.headers['content-length'] === '0')
        if (req.url === '/reserve' && emptyBody && !lease && leases.size === 0) {
          leases.set(connection, { token, state: 'reserved' })
          connection.once('close', () => leases.delete(connection))
          res.writeHead(200, { 'x-decoder-reservation': token, 'content-length': 0 }).end()
          return
        }
        if (
          req.url === '/activate' &&
          emptyBody &&
          lease?.state === 'reserved' &&
          req.headers['x-decoder-reservation'] === lease.token
        ) {
          lease.state = 'active'
          res.writeHead(204).end()
          return
        }
        if (
          req.url === '/decode' &&
          lease?.state === 'active' &&
          req.headers['x-decoder-reservation'] === lease.token
        ) {
          lease.state = 'running'
          const prefix = Buffer.alloc(1024 * 1024)
          res.writeHead(200, { 'content-length': prefix.length + 1 })
          const drained = res.write(prefix)
          if (drained) {
            bodyConsumed.resolve()
          } else {
            res.once('drain', () => bodyConsumed.resolve())
          }
          return
        }
        res.writeHead(403, { connection: 'close' }).end()
      })
    })
    onTestFinished(async () => {
      server.closeAllConnections()
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve))
      }
      await rm(root, { recursive: true, force: true })
    })
    await new Promise<void>((resolve) => server.listen(socket, resolve))
    const offer = await withWatchdog(
      reserveDispatcher(socket, image, 'decode'),
      'reserveDispatcher',
    )
    assert.ok(offer)
    onTestFinished(() => offer.release())
    assert.strictEqual(time.nextAt(), undefined)
    const pending = offer.run(Buffer.from('packet'))
    await withWatchdog(
      Promise.race([
        bodyConsumed.promise,
        pending.then(
          () => {
            throw new Error('stalled decode resolved unexpectedly')
          },
          (error: unknown) => {
            throw error
          },
        ),
      ]),
      'stalled decode body drain',
    )
    const timeoutAt = MEDIA_LIMITS.wallMilliseconds + 10_000
    assert.strictEqual(time.nextAt(), timeoutAt)
    time.advance(timeoutAt)
    await expect(settleWithoutRetry(time, pending)).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
      )
    })
    assert.strictEqual(time.nextAt(), undefined)
  })
})
