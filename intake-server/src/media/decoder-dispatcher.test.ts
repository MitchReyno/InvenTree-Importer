import { deferred, type TestHooks } from '@invimport/test-kit'
import { MEDIA_LIMITS } from '@invimport/media-decoder/protocol'
import { Agent, request } from 'node:http'
import { assert, describe, test } from 'vitest'
import { captureLogs } from '#test/support/logs.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { DECODER_IMAGE, scriptedDecoder } from '#test/support/scripted-decoder.ts'

useSystemClock()

/** One worker's connection, kept open from its reservation to its release. */
function connection(socketPath: string) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  const send = (path: string, headers: Record<string, string> = {}, body = Buffer.alloc(0)) =>
    new Promise<{ status: number; token: string; body: string }>((resolve, reject) => {
      const outgoing = request(
        {
          socketPath,
          agent,
          path,
          method: 'POST',
          headers: { 'content-length': body.length, 'x-decoder-image': DECODER_IMAGE, ...headers },
        },
        (response) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(chunk))
          response.on('end', () =>
            resolve({
              status: response.statusCode!,
              token: String(response.headers['x-decoder-reservation'] ?? ''),
              body: Buffer.concat(chunks).toString(),
            }),
          )
        },
      )
      outgoing.on('error', reject)
      outgoing.end(body)
    })
  return {
    send,
    status: async (...args: Parameters<typeof send>) => (await send(...args)).status,
    reserve: async (work = 'decode') => {
      const { token } = await send('/reserve', { 'x-decoder-work': work })
      return { 'x-decoder-reservation': token }
    },
    close: () => agent.destroy(),
  }
}
const PACKET = Buffer.from('packet')

async function dispatcher(
  t: TestHooks,
  capacity: 1 | 2 = 1,
  launch = async (packet: Buffer) => Buffer.from(`decoded ${packet.toString()}`),
) {
  const { server, socket, packets } = await scriptedDecoder(t, launch, capacity)
  /** Waits until a dropped connection's slot is free, which its close event does. */
  const idle = async () => {
    for (let turn = 0; !server.idleFor(0); turn += 1) {
      assert.isBelow(turn, 5_000, 'the slot was not given back')
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  return { server, packets, idle, connect: () => connection(socket) }
}

describe('decoder-dispatcher', () => {
  test('a reserved slot decodes once, with its own token', async (t) => {
    const { connect, packets } = await dispatcher(t)
    const worker = connect()

    const slot = await worker.reserve()
    assert.strictEqual(await worker.status('/activate', slot), 204)
    const decoded = await worker.send('/decode', slot, PACKET)

    assert.deepInclude(decoded, { status: 200, body: 'decoded packet' })
    assert.strictEqual(await worker.status('/decode', slot, PACKET), 403)
    assert.lengthOf(packets, 1)
    worker.close()
  })

  test('a decode out of turn is refused, and costs the worker its slot', async (t) => {
    const { connect, packets, idle } = await dispatcher(t)
    const refused = async (
      ask: (worker: ReturnType<typeof connection>, slot: Record<string, string>) => Promise<number>,
    ) => {
      const worker = connect()
      assert.strictEqual(await ask(worker, await worker.reserve()), 403)
      await idle()
      worker.close()
    }

    await refused((worker, slot) => worker.status('/decode', slot, PACKET))
    await refused((worker) => worker.status('/activate', { 'x-decoder-reservation': 'other' }))
    await refused(async (worker, slot) => {
      assert.strictEqual(await worker.status('/activate', slot), 204)
      return worker.status('/decode', {}, PACKET)
    })
    assert.lengthOf(packets, 0)
  })

  test('a held slot turns others away until its connection closes', async (t) => {
    const { connect, idle } = await dispatcher(t)
    const [holder, other] = [connect(), connect()]
    await holder.reserve()

    assert.strictEqual(await other.status('/reserve'), 503)
    assert.strictEqual(await other.status('/decode', {}, PACKET), 503)
    holder.close()
    await idle()
    assert.strictEqual(await other.status('/reserve'), 200)
    other.close()
  })

  test('maintenance takes at most one of two slots', async (t) => {
    const { connect } = await dispatcher(t, 2)
    const [render, backfill, upload] = [connect(), connect(), connect()]
    await render.reserve('figure')

    assert.strictEqual(await backfill.status('/reserve', { 'x-decoder-work': 'backfill' }), 503)
    assert.strictEqual(await upload.status('/reserve'), 200)
    for (const worker of [render, backfill, upload]) {
      worker.close()
    }
  })

  test('another image, path or kind of work, or an oversized input, is refused', async (t) => {
    const { connect, packets } = await dispatcher(t)
    const status = async (...args: Parameters<ReturnType<typeof connection>['send']>) => {
      const worker = connect()
      const answer = await worker.status(...args)
      worker.close()
      return answer
    }
    const other = { 'x-decoder-image': `sha256:${'b'.repeat(64)}` }

    assert.strictEqual(await status('/decode', other, PACKET), 403)
    assert.strictEqual(await status('/reserve', { 'x-decoder-image': 'latest' }), 403)
    assert.strictEqual(await status('/other'), 403)
    assert.strictEqual(await status('/reserve', { 'x-decoder-work': 'other' }), 400)
    assert.strictEqual(await status('/decode'), 413)
    assert.lengthOf(packets, 0)
  })

  test('a decode that fails is a 502, logged here, and gives its slot back', async (t) => {
    const logs = captureLogs(t)
    const failure = new Error('decoder_interrupted')
    const { connect, idle } = await dispatcher(t, 1, () => Promise.reject(failure))
    const worker = connect()

    assert.strictEqual(await worker.status('/decode', {}, PACKET), 502)
    await idle()
    assert.deepEqual(
      logs.records.map(({ event }) => event),
      ['decoder_decode_failed'],
    )
    worker.close()
  })

  test('an offer not taken up within ten seconds is withdrawn', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const { server, connect, idle } = await dispatcher(t)
    const worker = connect()
    await worker.reserve()

    time.advance(9_999)
    assert.isFalse(server.idleFor(0))
    time.advance(1)
    await idle()
    assert.isTrue(server.idleFor(0))
    assert.isFalse(server.idleFor(1))
    time.advance(1)
    assert.isTrue(server.idleFor(1))
    worker.close()
  })

  test('draining finishes the decode in hand and takes no other', async (t) => {
    const [started, finish] = [deferred<void>(), deferred<void>()]
    const { server, connect } = await dispatcher(t, 2, async () => {
      started.resolve()
      await finish.promise
      return Buffer.from('decoded')
    })
    const [holder, late] = [connect(), connect()]
    const decoding = holder.send('/decode', {}, PACKET)
    await started.promise
    const drained = server.drain()

    assert.strictEqual(await late.status('/reserve'), 503)
    finish.resolve()
    assert.strictEqual((await decoding).status, 200)
    holder.close()
    late.close()
    await drained
    assert.isFalse(server.listening)
  })

  test('a decode may be as large as the decoder accepts', async (t) => {
    const { connect } = await dispatcher(t, 1, async (packet) => Buffer.from(String(packet.length)))
    const worker = connect()
    const largest = Buffer.alloc(Math.max(MEDIA_LIMITS.sourceBytes, MEDIA_LIMITS.outputBytes))

    const decoded = await worker.send('/decode', {}, largest)

    assert.deepInclude(decoded, { status: 200, body: String(largest.length) })
    worker.close()
  })
})
