import { assert, expect, test, describe } from 'vitest'
import { PassThrough, Readable } from 'node:stream'
import { Frames, parseFrame, readBounded, RunnerFrameError } from '#/agents/shared-vm/frames.ts'

describe('frames', () => {
  test('stream boundaries do not split or merge two dispatch messages', async () => {
    const wire = new PassThrough()
    const frames = new Frames(wire)
    const first = Buffer.from('{"ready":"π"}')
    const second = Buffer.from('{"done":true}')
    const length = (data: Buffer) => {
      const header = Buffer.alloc(4)
      header.writeUInt32BE(data.length)
      return header
    }
    const packet = Buffer.concat([length(first), first, length(second), second])
    wire.write(packet.subarray(0, 2))
    const received = frames.read()
    wire.end(packet.subarray(2))
    assert.deepEqual(await received, { ready: 'π' })
    assert.deepEqual(await frames.read(), { done: true })
  })

  test('oversized or truncated messages are refused before dispatch', async () => {
    const oversized = new PassThrough()
    const header = Buffer.alloc(4)
    header.writeUInt32BE(0xffffffff)
    oversized.end(header)
    await expect(new Frames(oversized).read()).rejects.toThrow(/runner_frame_limit/)
    const partial = new PassThrough()
    partial.end(Buffer.from([0, 0, 0, 3, 123]))
    await expect(new Frames(partial).read()).rejects.toThrow(/runner_frame_truncated/)
  })

  /** What a failed frame operation rejected with. */
  async function failure(operation: Promise<unknown>) {
    const error = await operation.then(
      () => assert.fail('the frame was accepted'),
      (value: unknown) => value,
    )
    assert.ok(error instanceof RunnerFrameError, String(error))
    return error
  }

  function bytes(size: number, body = '') {
    const header = Buffer.alloc(4)
    header.writeUInt32BE(size)
    return Buffer.concat([header, Buffer.from(body)])
  }

  test('a frame over its limit names the limit and the size, whichever side finds it', async () => {
    const sent = await failure(new Frames(new PassThrough()).send({ body: 'x'.repeat(100) }, 50))
    assert.strictEqual(sent.code, 'runner_frame_limit')
    assert.deepEqual(sent.context, { limit_bytes: 50, size_bytes: 111 })

    const wire = new PassThrough()
    wire.end(bytes(51))
    const read = await failure(new Frames(wire).read(50))
    assert.strictEqual(read.code, 'runner_frame_limit')
    assert.deepEqual(read.context, { limit_bytes: 50, size_bytes: 51 })

    const body = await failure(readBounded(Readable.from([Buffer.alloc(30), Buffer.alloc(30)]), 50))
    assert.deepEqual(body.context, { limit_bytes: 50, size_bytes: 60 })
  })

  test("bytes that aren't a frame are refused without keeping any of them", async () => {
    for (const body of ['', '[1]', 'null', 'private-text{']) {
      const wire = new PassThrough()
      wire.end(bytes(body.length, body))
      const error = await failure(new Frames(wire).read())
      assert.strictEqual(error.code, 'invalid_runner_frame', body)
      assert.strictEqual(error.cause, undefined, body)
    }
    assert.throws(() => parseFrame(Buffer.from('private-text{')), /^invalid_runner_frame$/)
  })

  test('a peer gone between frames is told from one gone part-way through a frame', async () => {
    for (const [sent, code] of [
      [Buffer.alloc(0), 'runner_disconnected'],
      [Buffer.from([0, 0]), 'runner_frame_truncated'],
      [bytes(9), 'runner_frame_truncated'],
      [bytes(9, '{"a"'), 'runner_frame_truncated'],
    ] as const) {
      const wire = new PassThrough()
      wire.end(sent)
      const error = await failure(new Frames(wire).read())
      assert.strictEqual(error.code, code, String(sent.length))
      assert.strictEqual(error.connectionLost, true)
    }
  })

  test("a socket's own error is the cause of the lost connection", async () => {
    const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    const wire = new PassThrough()
    const waiting = failure(new Frames(wire).read())
    wire.destroy(reset)
    const error = await waiting
    assert.strictEqual(error.code, 'runner_disconnected')
    assert.strictEqual(error.cause, reset)
    const refused = await failure(new Frames(wire).send({ late: true }))
    assert.strictEqual(refused.code, 'runner_disconnected')

    // The error above comes before the read has begun to wait. This one ends its wait.
    const idle = new PassThrough()
    const reader = new Frames(idle)
    const waits = new Promise<void>((resolve) => {
      idle.on('newListener', (event) => {
        if (event === 'error') {
          resolve()
        }
      })
    })
    const interrupted = failure(reader.read())
    await waits
    idle.emit('error', reset)
    const ended = await interrupted
    assert.strictEqual(ended.code, 'runner_disconnected')
    assert.strictEqual(ended.cause, reset)
    assert.strictEqual(idle.listenerCount('readable'), 0, 'the wait leaves no listener')

    // An error that lands while no read waits is kept for the next one.
    const quiet = new PassThrough()
    const frames = new Frames(quiet)
    quiet.emit('error', reset)
    const held = await failure(frames.read())
    assert.strictEqual(held.code, 'runner_disconnected')
    assert.strictEqual(held.cause, reset)
  })
})
