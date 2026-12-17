import { manualClock, useClock } from '#test/support/clocks.ts'
import { deferred } from '@invimport/test-kit'
import { test, describe } from 'vitest'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createDecoderDispatcher } from '#/media/decoder-dispatcher.ts'
import {
  DecoderDispatcherBusyError,
  requestDecode,
  reserveDispatcher,
} from '#/media/dispatcher-client.ts'
import { MEDIA_LIMITS } from '@invimport/media-decoder/protocol'

describe('dispatcher-client', () => {
  const image = `sha256:${'a'.repeat(64)}`
  const pinnedImagePattern = /^sha256:[0-9a-f]{64}$/

  /** Wait until `requestDecode` has finished its I/O turn and scheduled its retry sleep at `at`. */
  async function waitForRetryAt(time: ReturnType<typeof manualClock>, at: number) {
    for (let attempt = 0; attempt < 2_000; attempt += 1) {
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
        res.writeHead(200).end('decoded')
      })
    })
    await new Promise<void>((resolve) => server.listen(socket, resolve))
    return {
      socket,
      requests: () => requests,
      close: async () => {
        await new Promise((resolve) => server.close(resolve))
        await rm(root, { recursive: true, force: true })
      },
    }
  }

  test('a request waits while another decode holds the dispatcher, then runs', async (t) => {
    const time = manualClock(0)
    useClock(t, time.clock)
    const held = await dispatcher(2)
    try {
      const pending = requestDecode(held.socket, image, Buffer.from('packet'), 5_000)
      await waitForRetryAt(time, 500)
      assert.equal(held.requests(), 1)
      // A wall-clock jump forward must not cut the monotonic busy-wait deadline short.
      time.stepWall(60_000)
      time.advance(500)
      await waitForRetryAt(time, 1_000)
      assert.equal(held.requests(), 2)
      time.advance(500)
      const output = await pending
      assert.equal(output.toString(), 'decoded')
      assert.equal(held.requests(), 3)
      assert.equal(time.nextAt(), undefined)
    } finally {
      await held.close()
    }
  })

  test('a dispatcher busy past the wait fails as busy, so the caller knows nothing ran', async (t) => {
    const time = manualClock(0)
    useClock(t, time.clock)
    const held = await dispatcher(Number.POSITIVE_INFINITY)
    try {
      const pending = requestDecode(held.socket, image, Buffer.from('packet'), 200)
      await waitForRetryAt(time, 500)
      assert.equal(held.requests(), 1)
      // A wall-clock rollback must not extend the monotonic deadline past 200 ms.
      time.stepWall(-60_000)
      time.advance(500)
      await assert.rejects(pending, DecoderDispatcherBusyError)
      assert.equal(held.requests(), 2)
      assert.equal(time.nextAt(), undefined)
    } finally {
      await held.close()
    }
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
    await new Promise<void>((resolve) => server.listen(socket, resolve))
    return {
      socket,
      ran,
      waitForSlotTaken: () => taken.promise,
      releaseSlot: () => {
        const current = release
        taken = deferred<void>()
        release = deferred<void>()
        current.resolve()
      },
      close: async () => {
        release.resolve()
        await server.drain()
        await rm(root, { recursive: true, force: true })
      },
    }
  }

  test('an upload decode waits for a render holding the slot, and a render asks once', async (t) => {
    const time = manualClock(0)
    useClock(t, time.clock)
    const dispatch = await singleSlotDispatcher()
    try {
      // A render holds the slot; the upload decode behind it waits and then runs.
      const render = requestDecode(dispatch.socket, image, Buffer.from('render'), 0)
      await dispatch.waitForSlotTaken()
      const upload = requestDecode(dispatch.socket, image, Buffer.from('upload'))
      await waitForRetryAt(time, 500)
      dispatch.releaseSlot()
      assert.equal((await render).toString(), 'decoded')
      time.advance(500)
      await dispatch.waitForSlotTaken()
      dispatch.releaseSlot()
      assert.equal((await upload).toString(), 'decoded')

      // An upload decode holds the slot; a render asks once and is told it is busy.
      const holding = requestDecode(dispatch.socket, image, Buffer.from('upload 2'))
      await dispatch.waitForSlotTaken()
      await assert.rejects(
        requestDecode(dispatch.socket, image, Buffer.from('render 2'), 0),
        DecoderDispatcherBusyError,
      )
      dispatch.releaseSlot()
      await holding
      assert.deepEqual(dispatch.ran, ['render', 'upload', 'upload 2'])
      assert.equal(time.nextAt(), undefined)
    } finally {
      await dispatch.close()
    }
  })

  test('a stalled decode response aborts on the monotonic timeout and reserve clears its timers', async (t) => {
    const time = manualClock(0)
    useClock(t, time.clock)
    const root = await mkdtemp(join(tmpdir(), 'dispatch-'))
    const socket = join(root, 'worker.sock')
    const token = '00000000-0000-4000-8000-000000000001'
    let leaseState: 'none' | 'reserved' | 'active' = 'none'
    const bodyConsumed = deferred<void>()
    // Enforces image + /reserve -> /activate -> /decode token checks like decoder-dispatcher.ts:83-164,
    // then stalls mid-body after the client has drained >1 MiB (exceeding the Unix socket buffer so
    // drain proves the client received headers and entered the response body loop).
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
      req.resume()
      req.on('end', () => {
        if (req.url === '/reserve' && leaseState === 'none') {
          leaseState = 'reserved'
          res.writeHead(200, { 'x-decoder-reservation': token, 'content-length': 0 }).end()
          return
        }
        if (
          req.url === '/activate' &&
          leaseState === 'reserved' &&
          req.headers['x-decoder-reservation'] === token
        ) {
          leaseState = 'active'
          res.writeHead(204).end()
          return
        }
        if (
          req.url === '/decode' &&
          leaseState === 'active' &&
          req.headers['x-decoder-reservation'] === token
        ) {
          res.writeHead(200)
          const drained = res.write(Buffer.alloc(1024 * 1024))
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
    await new Promise<void>((resolve) => server.listen(socket, resolve))
    try {
      const offer = await reserveDispatcher(socket, image, 'decode')
      assert.ok(offer)
      assert.equal(time.nextAt(), undefined)
      try {
        const pending = offer.run(Buffer.from('packet'))
        await bodyConsumed.promise
        const timeoutAt = MEDIA_LIMITS.wallMilliseconds + 10_000
        assert.equal(time.nextAt(), timeoutAt)
        time.advance(timeoutAt)
        await assert.rejects(pending, (error: unknown) => {
          return (
            error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
          )
        })
        assert.equal(time.nextAt(), undefined)
      } finally {
        offer.release()
      }
    } finally {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      await rm(root, { recursive: true, force: true })
    }
  })
})
