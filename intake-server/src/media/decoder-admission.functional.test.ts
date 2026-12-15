import { discardLog } from '#/events/log.ts'
import { systemClock } from '#/time/clock.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { barrier } from '#test/support/test-barrier.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  DecoderDispatcherBusyError,
  reserveDispatcher,
  type DecoderWork,
} from '#/media/dispatcher-client.ts'
import { reservedLauncher, withWaitingAdmission } from '#/media/decoder-admission.ts'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Agent, request } from 'node:http'
import { test } from 'node:test'
import type { AddressInfo } from 'node:net'
import { createDecoderDispatcher } from '#/media/decoder-dispatcher.ts'
import { recordingLog } from '#/events/log.ts'
import { describe } from 'node:test'

describe('decoder-admission', () => {
  const image = `sha256:${'a'.repeat(64)}`

  test('two clients can reserve before sending bytes and a third stays unadmitted', async (t) => {
    const executed: string[] = []
    const server = createDecoderDispatcher(
      image,
      2,
      async (_image, packet) => {
        executed.push(packet.toString())
        return packet
      },
      discardLog(systemClock),
      systemClock,
    )
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const clients = Array.from({ length: 3 }, () => new Agent({ keepAlive: true, maxSockets: 1 }))
    t.after(async () => {
      for (const client of clients) client.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })
    const send = (agent: Agent, path: string, body = '', reservation = '') =>
      new Promise<{ status: number | undefined; token: string }>((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port: (server.address() as AddressInfo).port,
            agent,
            method: 'POST',
            path,
            headers: {
              'x-decoder-image': image,
              'x-decoder-reservation': reservation,
              'content-length': Buffer.byteLength(body),
            },
          },
          (res) => {
            res.resume()
            res.once('end', () =>
              resolve({
                status: res.statusCode,
                token: String(res.headers['x-decoder-reservation'] ?? ''),
              }),
            )
          },
        )
        req.on('error', reject)
        req.end(body)
      })
    const first = await send(clients[0]!, '/reserve')
    const second = await send(clients[1]!, '/reserve')
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.ok(first.token && second.token && first.token !== second.token)
    assert.equal((await send(clients[2]!, '/reserve')).status, 503)
    assert.deepEqual(executed, [])
    assert.equal((await send(clients[2]!, '/decode', 'stolen', second.token)).status, 403)
    assert.equal((await send(clients[1]!, '/activate', '', second.token)).status, 204)
    assert.equal((await send(clients[1]!, '/decode', 'second', second.token)).status, 200)
    assert.equal((await send(clients[2]!, '/reserve')).status, 503)
    assert.equal((await send(clients[1]!, '/decode', 'duplicate', second.token)).status, 403)
    assert.equal((await send(clients[2]!, '/reserve')).status, 200)
    assert.equal((await send(clients[0]!, '/activate', '', first.token)).status, 204)
    assert.equal((await send(clients[0]!, '/decode', 'first', first.token)).status, 200)
    assert.deepEqual(executed, ['second', 'first'])
  })

  test('a worker releases an unused reservation and the next worker can decode', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'media-admit-'))
    const socket = join(root, 'worker.sock')
    const server = createDecoderDispatcher(
      image,
      1,
      async (_image, packet) => packet,
      discardLog(systemClock),
      systemClock,
    )
    server.listen(socket)
    await once(server, 'listening')
    t.after(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    })
    const first = await reserveDispatcher(socket, image)
    assert.ok(first)
    try {
      assert.equal(await reserveDispatcher(socket, image), null)
    } finally {
      first.release()
    }
    const next = await reserveDispatcher(socket, image)
    assert.ok(next)
    try {
      assert.deepEqual(await next.run(Buffer.from('one job')), Buffer.from('one job'))
      await assert.rejects(next.run(Buffer.from('again')), /decoder_dispatch_refused/)
    } finally {
      next.release()
    }
  })

  test('activated staging survives the unused-offer deadline and holds output capacity until release', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'media-active-'))
    const socket = join(root, 'worker.sock')
    const server = createDecoderDispatcher(
      image,
      1,
      async (_image, packet) => packet,
      discardLog(systemClock),
      systemClock,
    )
    server.listen(socket)
    await once(server, 'listening')
    t.after(async () => {
      await server.drain()
      await rm(root, { recursive: true, force: true })
    })
    const held = await reserveDispatcher(socket, image, 'figure')
    assert.ok(held)
    try {
      // TODO(#902): the expiry timer was scheduled before this mock, so the tick does not fire it.
      t.mock.timers.enable({ apis: ['setTimeout'] })
      t.mock.timers.tick(12_000)
      t.mock.timers.reset()
      assert.deepEqual(await held.run(Buffer.from('staged')), Buffer.from('staged'))
      assert.equal(await reserveDispatcher(socket, image), null)
    } finally {
      held.release()
    }
  })

  test('an unconfirmed Docker removal keeps the slot until the engine confirms absence', async () => {
    const { reapDecoder } = await import('#/media/decoder-cleanup.ts')
    const attempts: string[] = []
    let retries = 0
    await reapDecoder(
      'bench-media-test',
      async (args) => {
        attempts.push(args[0])
        if (args[0] === 'rm' || retries === 0) throw new Error('engine unavailable')
        return retries === 1 ? 'existing-child' : ''
      },
      async () => {
        retries++
      },
    )
    assert.deepEqual(attempts, ['rm', 'container', 'rm', 'container', 'rm', 'container'])
    assert.equal(retries, 2)
  })

  test('disconnecting during a launch holds capacity through child exit and repeated drain', async () => {
    const root = await mkdtemp(join(tmpdir(), 'media-running-'))
    const socket = join(root, 'worker.sock')
    const started = barrier()
    const exited = barrier()
    const server = createDecoderDispatcher(
      image,
      1,
      async (_image, bytes) => {
        started.resolve()
        await exited.promise
        return bytes
      },
      discardLog(systemClock),
      systemClock,
    )
    server.listen(socket)
    await once(server, 'listening')
    try {
      const first = await reserveDispatcher(socket, image)
      assert.ok(first)
      const interrupted = assert.rejects(first.run(Buffer.from('in flight')))
      await started.promise
      first.release()
      await interrupted
      assert.equal(await reserveDispatcher(socket, image), null)
      const closing = server.drain()
      assert.equal(server.drain(), closing)
      assert.equal(await reserveDispatcher(socket, image), null)
      exited.resolve()
      await closing
    } finally {
      exited.resolve()
      await server.drain()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a replacement fences an already-created decoder before its delayed start can run', async () => {
    const { retireOwnerDecoders } = await import('#/media/decoder-cleanup.ts')
    const id = 'a'.repeat(64)
    let created = true
    const calls: string[][] = []
    await retireOwnerDecoders('test-owner', async (args) => {
      calls.push(args)
      if (args[0] === 'rm') {
        created = false
        return ''
      }
      assert.ok(args.includes('--all'))
      assert.ok(args.includes('label=bench.intake.decoder-owner=test-owner'))
      return id
    })
    assert.equal(created, false)
    assert.deepEqual(calls[1], ['rm', '--force', id])
  })

  test('worktrees with distinct pinned images share the local owner and both make progress', async () => {
    const { reserveLocalDecoder } = await import('#/media/local-launcher.ts')
    const directory = await mkdtemp(join(tmpdir(), 'media-worktrees-'))
    const other = 'sha256:' + 'b'.repeat(64)
    try {
      for (const selected of [image, other, image, other]) {
        const offer = await reserveLocalDecoder(selected, 'decode', directory, systemClock)
        assert.ok(offer)
        try {
          assert.equal(
            await reserveLocalDecoder(
              selected === image ? other : image,
              'decode',
              directory,
              systemClock,
            ),
            null,
          )
        } finally {
          offer.release()
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test('an image tool takes its decoder slot from the shared owner, waiting while it is busy', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'media-admit-'))
    const socket = join(root, 'worker.sock')
    const executed: string[] = []
    const server = createDecoderDispatcher(
      image,
      1,
      async (_image, packet) => {
        executed.push(packet.toString())
        return packet
      },
      discardLog(systemClock),
      systemClock,
    )
    server.listen(socket)
    await once(server, 'listening')
    t.after(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    })
    const reserve = (pinned: string, kind: DecoderWork) => reserveDispatcher(socket, pinned, kind)
    const decode = () => reservedLauncher(image)!(Buffer.from('tool'))
    // An upload's decode holds the host's one slot.
    const upload = await reserveDispatcher(socket, image, 'decode')
    assert.ok(upload)
    await assert.rejects(
      withWaitingAdmission(image, 'figure', 300, decode, reserve, systemClock),
      DecoderDispatcherBusyError,
    )
    assert.deepEqual(executed, [])
    // The slot frees while the tool waits, and the tool's decode runs through the owner.
    const waiting = withWaitingAdmission(image, 'figure', 5000, decode, reserve, systemClock)
    setTimeout(() => upload.release(), 200)
    assert.equal((await waiting).toString(), 'tool')
    assert.deepEqual(executed, ['tool'])
  })

  test('a decoder slot offered after the image tool’s wait has run out is given back unused', async () => {
    let released = 0
    let ran = 0
    const late = async () => {
      await delay(150)
      return { run: async (packet: Buffer) => packet, release: () => void released++ }
    }
    await assert.rejects(
      withWaitingAdmission(image, 'figure', 50, async () => void ran++, late, systemClock),
      DecoderDispatcherBusyError,
    )
    assert.equal(ran, 0)
    assert.equal(released, 1)
  })

  test('a decode whose launch fails answers 502 and records the error', async (t) => {
    const log = recordingLog({ clock: systemClock, role: 'decoder-dispatcher' })
    const server = createDecoderDispatcher(
      image,
      1,
      async () => {
        throw Object.assign(new Error('No such image'), { code: 'ERR_DECODER_IMAGE' })
      },
      log,
      systemClock,
    )
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          method: 'POST',
          path: '/decode',
          headers: { 'x-decoder-image': image, 'content-length': 4 },
        },
        (res) => {
          res.resume()
          res.once('end', () => resolve(res.statusCode))
        },
      )
      req.on('error', reject)
      req.end('page')
    })

    assert.equal(status, 502)
    assert.deepEqual(
      log.records.map((record) => record.event),
      ['decoder_decode_failed'],
    )
    const cause = (log.records[0].error as { cause: { message: string; code: string } }).cause
    assert.deepEqual([cause.message, cause.code], ['No such image', 'ERR_DECODER_IMAGE'])
  })
})
