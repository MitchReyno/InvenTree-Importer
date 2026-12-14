// A VM turn's raw output record at each hop: the trailing frame's checks, the bounded reader that
// owns the connection after the terminal frame, and each endpoint's send and receipt of it.
import { test, type TestContext, describe } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createConnection, createServer as createNetServer, type Socket } from 'node:net'
import { Duplex } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { Frames, frameLimit } from '#/agents/shared-vm/frames.ts'
import {
  awaitTrailer,
  RAW_OUTPUT_TRAILER_WAIT_MS,
  readTrailer,
  receivedCutoff,
  trailerBytes,
  trailerSource,
  type TrailerDrop,
} from '#/agents/shared-vm/raw-output-trailer.ts'
import { RawOutputSink } from '#/agents/raw-output.ts'
import { isolatedToolTurnAt } from '#/agents/shared-vm/tool-client.ts'
import { serveWorkerTurn } from '#/agents/shared-vm/worker-turn.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import {
  closes,
  frameBytes,
  guestManifest,
  toolWorkerListening,
  wire,
} from '#test/support/vm-wire.ts'
import { testScope } from '#test/support/test-scope.ts'
import { capture, dropEvents, handshake, leaves } from '#test/support/raw-output-fixtures.ts'

describe('shared-vm-raw-output', () => {
  const withheld: RawOutputCaptureDto = {
    ...capture(''),
    stdout: { ...capture('').stdout, bytes_read: 5 },
    withheld: 'credentials_unestablished',
  }

  const claude = { provider: 'claude', authentication: 'subscription' } as const

  const codex = { provider: 'codex', authentication: 'subscription' } as const

  /** A connected pair: the reader's `Frames` and the sender's raw socket. */
  async function pair(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), 'trailer-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 's.sock')
    const server = createNetServer()
    server.listen(path)
    await once(server, 'listening')
    t.after(() => server.close())
    const accepted = once(server, 'connection') as Promise<[Socket]>
    const reader = createConnection(path)
    t.after(() => reader.destroy())
    await once(reader, 'connect')
    const [sender] = await accepted
    // The receiver closes with bytes unread on purpose, which the sender may see as a reset; any
    // other sender error fails the test.
    const unexpected: Error[] = []
    sender.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE') unexpected.push(error)
    })
    t.after(() => assert.deepEqual(unexpected, []))
    t.after(() => sender.destroy())
    return { reader, frames: new Frames(reader), sender }
  }

  test('the sender checks the record and its frame size before sending', async () => {
    const events = await dropEvents(async () => {
      assert.equal(trailerBytes({ ...capture(), redactions: -1 }, 'worker'), undefined)
      // No record within its field limits passes the frame limit, so a smaller one stands in.
      assert.equal(trailerBytes(capture(), 'final', 64), undefined)
    })
    assert.deepEqual(events, [
      { event: 'raw_output_dropped', hop: 'worker', reason: 'invalid' },
      { event: 'raw_output_dropped', hop: 'final', reason: 'oversized' },
    ])
    const bytes = trailerBytes(capture(), 'worker')!
    assert.deepEqual(JSON.parse(bytes.toString('utf8')), { raw_output: capture() })
  })

  test('a receiver keeps a valid record and drops an invalid one or text on a withheld route', async () => {
    assert.deepEqual(readTrailer({ raw_output: capture() }, claude, 'final'), capture())
    assert.deepEqual(readTrailer({ raw_output: withheld }, codex, 'final'), withheld)
    assert.deepEqual(
      readTrailer(
        { raw_output: capture() },
        { provider: 'codex', authentication: 'api_key' },
        'final',
      ),
      capture(),
    )
    const events = await dropEvents(async () => {
      assert.equal(readTrailer({ raw_output: capture(), extra: 1 }, claude, 'final'), undefined)
      assert.equal(readTrailer({ raw_output: { stdout: 'x' } }, claude, 'worker'), undefined)
      // A Codex subscription keeps totals only, however well formed its text is.
      assert.equal(readTrailer({ raw_output: capture() }, codex, 'worker'), undefined)
    })
    assert.deepEqual(
      events.map((event) => event.reason),
      ['invalid', 'invalid', 'withheld_route'],
    )
  })

  test('the reader takes a trailer in time and closes the connection', async (t) => {
    const { frames, reader, sender } = await pair(t)
    sender.write(frameBytes({ raw_output: capture() }))
    const record = await awaitTrailer({
      frames,
      socket: reader,
      route: claude,
      hop: 'final',
      cutoff: performance.now() + 10_000,
    })
    assert.deepEqual(record, capture())
    await closes(reader)
  })

  /** A record whose stdout and stderr are `stdout` and `stderr`, totals to match. */
  function filledCapture(stdout: string, stderr: string): RawOutputCaptureDto {
    const base = capture(stdout)
    const bytes = Buffer.byteLength(stderr)
    return {
      ...base,
      stderr: {
        text: stderr,
        bytes_read: bytes,
        bytes_kept: bytes,
        bytes_omitted: 0,
        bytes_refused: 0,
      },
    }
  }

  test('a record of control characters at every limit fits the frame and is read in time', async (t) => {
    // U+0001 is stored as six bytes: 1,536 KiB of stdout and 384 KiB of stderr, stored.
    const record = filledCapture('\u0001'.repeat(256 * 1024), '\u0001'.repeat(64 * 1024))
    const bytes = trailerBytes(record, 'worker')
    assert.ok(bytes)
    assert.ok(bytes.length < frameLimit, `${bytes.length} bytes`)
    const { frames, reader, sender } = await pair(t)
    sender.write(frameBytes({ raw_output: record }))
    const started = performance.now()
    const read = await awaitTrailer({
      frames,
      socket: reader,
      route: claude,
      hop: 'final',
      cutoff: started + RAW_OUTPUT_TRAILER_WAIT_MS,
    })
    assert.deepEqual(read, record)
  })

  test('a 512 KiB stdout tail of plain text is sent and kept, and so is an older-limit record', async (t) => {
    // 576 KiB with the head: over the older 256 KiB limit, so an older coordinator drops it as
    // invalid and keeps the turn's outcome, as an invalid trailer does today.
    const tail = filledCapture('a'.repeat(576 * 1024), 'b'.repeat(384 * 1024))
    const older = filledCapture('a'.repeat(256 * 1024), 'b'.repeat(64 * 1024))
    for (const record of [tail, older]) {
      assert.ok(trailerBytes(record, 'worker'))
      assert.deepEqual(readTrailer({ raw_output: record }, claude, 'final'), record)
      const { frames, reader, sender } = await pair(t)
      sender.write(frameBytes({ raw_output: record }))
      const read = await awaitTrailer({
        frames,
        socket: reader,
        route: claude,
        hop: 'final',
        cutoff: performance.now() + 10_000,
      })
      assert.deepEqual(read, record)
    }
  })

  test('a stalled, malformed, truncated, oversized or aborted trailer loses only the record', async (t) => {
    const written = (sender: Socket, bytes: Buffer) =>
      new Promise<void>((resolve, reject) =>
        sender.write(bytes, (error) => (error ? reject(error) : resolve())),
      )
    const cases: [string, TrailerDrop, (sender: Socket) => Promise<void>, AbortController?][] = [
      ['stall', 'late', async () => {}],
      [
        'malformed',
        'unreadable',
        (sender) => written(sender, Buffer.concat([Buffer.from([0, 0, 0, 3]), Buffer.from('{x}')])),
      ],
      [
        'truncated',
        'unreadable',
        async (sender) => {
          await written(sender, frameBytes({ raw_output: capture() }).subarray(0, 20))
          sender.end()
        },
      ],
      [
        'oversized',
        'unreadable',
        (sender) => written(sender, Buffer.from([0x7f, 0xff, 0xff, 0xff])),
      ],
      ['closed', 'unreadable', async (sender) => void sender.end()],
      ['aborted', 'late', async () => {}, new AbortController()],
    ]
    for (const [name, reason, send, abort] of cases) {
      const { frames, reader, sender } = await pair(t)
      await send(sender)
      const started = performance.now()
      const waiting = awaitTrailer({
        frames,
        socket: reader,
        route: claude,
        hop: 'final',
        cutoff: started + 10_000,
        signal: abort?.signal,
        waitMs: 300,
      })
      abort?.abort()
      const events = await dropEvents(async () => assert.equal(await waiting, undefined, name))
      assert.ok(performance.now() - started < 1_000, `${name} settled in time`)
      assert.deepEqual(
        events.map((event) => event.reason),
        [reason],
        name,
      )
      await closes(reader)
    }
  })

  test('no time left before the cutoff waits for nothing', async (t) => {
    const { frames, reader, sender } = await pair(t)
    sender.write(frameBytes({ raw_output: capture() }))
    const events = await dropEvents(async () => {
      assert.equal(
        await awaitTrailer({
          frames,
          socket: reader,
          route: claude,
          hop: 'final',
          cutoff: performance.now() - 1,
        }),
        undefined,
      )
    })
    assert.deepEqual(
      events.map((event) => event.reason),
      ['late'],
    )
    await closes(reader)
  })

  test('a frame read after the wait is late, though it beat an overdue timer', async (t) => {
    const { frames, reader, sender } = await pair(t)
    sender.write(frameBytes({ raw_output: capture() }))
    // The clock reads the start, then a busy loop's 600 ms later when the frame is parsed.
    const clock = [1_000, 1_600]
    const events = await dropEvents(async () => {
      assert.equal(
        await awaitTrailer({
          frames,
          socket: reader,
          route: claude,
          hop: 'final',
          cutoff: 60_000,
          now: () => clock.shift() ?? 1_600,
        }),
        undefined,
      )
    })
    assert.deepEqual(
      events.map((event) => event.reason),
      ['late'],
    )
    await closes(reader)
  })

  test('a record whose check ends after the wait is late', async (t) => {
    const { frames, reader, sender } = await pair(t)
    sender.write(frameBytes({ raw_output: capture() }))
    let time = 1_000
    // `readTrailer` reads the route only after the record passes its check: a slow check.
    const route = {
      provider: 'claude',
      get authentication() {
        time = 1_600
        return 'subscription' as const
      },
    } as const
    const events = await dropEvents(async () => {
      assert.equal(
        await awaitTrailer({
          frames,
          socket: reader,
          route,
          hop: 'final',
          cutoff: 60_000,
          now: () => time,
        }),
        undefined,
      )
    })
    assert.deepEqual(
      events.map((event) => event.reason),
      ['late'],
    )
    await closes(reader)
  })

  test("a received cutoff counts from the command's arrival", () => {
    assert.equal(
      receivedCutoff({ cutoff_ms: 5_000 }, () => 1_000),
      6_000,
    )
    assert.equal(receivedCutoff({ cutoff_ms: -1 }), undefined)
    assert.equal(receivedCutoff({ cutoff_ms: 1.5 }), undefined)
  })

  test('the tool worker sends its trailer after the terminal frame, only under the handshake', async (t) => {
    const scope = testScope(t)
    for (const [name, env, offered, trailer] of [
      ['negotiated', '1', true, true],
      ['offered to a worker without the handshake', undefined, true, false],
      ['not offered', '1', false, false],
    ] as const) {
      handshake(t, env)
      const worker = await toolWorkerListening(
        scope,
        () => leaves(capture(), new NativeSessionError('agent_turn_failed')),
        'claude',
      )
      const supervisor = scope.socket(createConnection(worker.socketPath))
      await once(supervisor, 'connect')
      const peer = wire(supervisor)
      peer.send({
        manifest: guestManifest('shared-vm-agent/3', 'claude'),
        identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
        opening: { text: 'Opening', instructions: 'Rules', tools: [] },
        ...(offered ? { raw_output: { cutoff_ms: 10_000 } } : {}),
      })
      assert.deepEqual(await peer.frame(), { outcome: 'agent_turn_failed' }, name)
      if (trailer) {
        assert.deepEqual(await peer.frame(), { raw_output: capture() }, name)
      }
      assert.deepEqual(await peer.end(), Buffer.alloc(0), name)
      await worker.running
    }
  })

  test("the guest's tool client takes the worker's trailer, and goes on without one", async (t) => {
    const scope = testScope(t)
    for (const [name, workerSends, record] of [
      ['negotiated', true, capture()],
      ['an older worker sends none', false, undefined],
    ] as const) {
      handshake(t, '1')
      // An image without the label launches its worker without the handshake.
      const worker = await toolWorkerListening(
        scope,
        () => leaves(capture(), new NativeSessionError('agent_turn_failed'), 100),
        'claude',
        workerSends,
      )
      const sink = new RawOutputSink(performance.now() + 10_000)
      const ended = await isolatedToolTurnAt(worker.socketPath)(
        {
          manifest: guestManifest('shared-vm-agent/3', 'claude'),
          identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
          cwd: '/unused',
          signal: AbortSignal.timeout(10_000),
          rawOutput: sink,
        },
        { text: 'Opening', instructions: 'Rules', tools: [] },
        async () => ({}),
      ).then(
        () => undefined,
        (error: unknown) => error,
      )
      assert.ok(ended instanceof NativeSessionError, name)
      const started = performance.now()
      assert.deepEqual(await sink.take(), record, name)
      assert.ok(performance.now() - started < 1_000, name)
      await worker.running
    }
  })

  test('a trailer that has arrived is read only when its sink is taken', async (t) => {
    const { frames, reader, sender } = await pair(t)
    sender.write(frameBytes({ raw_output: capture() }))
    await sleep(50)
    let reads = 0
    const read = frames.readBytes.bind(frames)
    frames.readBytes = (...args) => {
      reads += 1
      return read(...args)
    }
    const sink = new RawOutputSink(performance.now() + 10_000)
    sink.collect(
      trailerSource(
        'claude',
        () =>
          awaitTrailer({
            frames,
            socket: reader,
            route: claude,
            hop: 'final',
            cutoff: sink.cutoff,
            signal: sink.discarded,
          }),
        reader,
        sink.discarded,
        sink.cutoff,
      ),
    )
    // Settlement would run here; the trailer waits, unread.
    await sleep(50)
    assert.equal(reads, 0)
    assert.deepEqual(await sink.take(), capture())
    assert.equal(reads, 1)
  })

  test('a trailer source discarded before it is taken closes its socket unread', async (t) => {
    const { frames, reader, sender } = await pair(t)
    sender.write(frameBytes({ raw_output: capture() }))
    let reads = 0
    const sink = new RawOutputSink(performance.now() + 10_000)
    sink.collect(
      trailerSource(
        'claude',
        () => {
          reads += 1
          return awaitTrailer({
            frames,
            socket: reader,
            route: claude,
            hop: 'final',
            cutoff: sink.cutoff,
          })
        },
        reader,
        sink.discarded,
        sink.cutoff,
      ),
    )
    sink.discard()
    await closes(reader)
    assert.equal(reads, 0)
  })

  test('the tool worker takes its record only once its terminal frame is written', async () => {
    let releaseWrite: (() => void) | undefined
    let written = 0
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, done) {
        written += 1
        releaseWrite = () => done()
      },
      final(done) {
        done()
      },
    })
    let taken = 0
    const sink = new RawOutputSink(performance.now() + 10_000)
    const take = sink.take.bind(sink)
    sink.take = (...args) => {
      taken += 1
      return take(...args)
    }
    const serving = serveWorkerTurn(socket, async (_frames, raw) => {
      raw.sink = sink
    })
    while (written === 0) {
      await sleep(5)
    }
    // The terminal frame is still being written.
    await sleep(30)
    assert.equal(taken, 0)
    releaseWrite!()
    await serving
    assert.equal(taken, 1)
  })

  test('a trailer still unread at the cutoff has its socket closed', async (t) => {
    const { frames, reader, sender } = await pair(t)
    sender.write(frameBytes({ raw_output: capture() }))
    const sink = new RawOutputSink(performance.now() + 50)
    let reads = 0
    sink.collect(
      trailerSource(
        'claude',
        () => {
          reads += 1
          return awaitTrailer({
            frames,
            socket: reader,
            route: claude,
            hop: 'final',
            cutoff: sink.cutoff,
          })
        },
        reader,
        sink.discarded,
        sink.cutoff,
      ),
    )
    // Settlement still running past the cutoff: the socket closes without being read.
    await closes(reader)
    assert.equal(reads, 0)
    assert.equal(await sink.take(), undefined)
  })

  test('a tool worker whose terminal frame fails to send keeps no record', async () => {
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, done) {
        done(new Error('peer gone'))
      },
      final(done) {
        done()
      },
    })
    socket.on('error', () => undefined)
    let taken = 0
    const sink = new RawOutputSink(performance.now() + 10_000)
    const take = sink.take.bind(sink)
    sink.take = (...args) => {
      taken += 1
      return take(...args)
    }
    await serveWorkerTurn(socket, async (_frames, raw) => {
      raw.sink = sink
    })
    assert.equal(taken, 0)
    assert.equal(sink.discarded.aborted, true)
  })

  test('a tool worker turn that rejects without a reason still reports a failure', async () => {
    const written: Buffer[] = []
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        written.push(Buffer.from(chunk))
        done()
      },
      final(done) {
        done()
      },
    })
    await serveWorkerTurn(socket, () => Promise.reject(undefined))
    const bytes = Buffer.concat(written)
    const frame = JSON.parse(bytes.subarray(4, 4 + bytes.readUInt32BE(0)).toString('utf8'))
    assert.notEqual(frame.outcome, 'done')
  })

  test('reading the terminal frame leaves an already-buffered trailer unread in the socket', async (t) => {
    const { frames, reader, sender } = await pair(t)
    const terminal = frameBytes({ done: true })
    const trailer = frameBytes({ raw_output: capture('x'.repeat(60_000)) })
    sender.write(terminal)
    sender.write(trailer)
    // Both chunks buffered before the first read.
    while (reader.readableLength < terminal.length + trailer.length) {
      await sleep(10)
    }
    assert.deepEqual(await frames.read(), { done: true })
    assert.equal(reader.readableLength, trailer.length)
  })

  test('a socket error between frame reads is held for the next read, not thrown', async () => {
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, done) {
        done()
      },
    })
    const frames = new Frames(socket)
    // No read is waiting: without the reader's own listener this would be an uncaught error.
    socket.emit('error', new Error('reset by peer'))
    await assert.rejects(frames.read(), /reset by peer/)
  })
})
