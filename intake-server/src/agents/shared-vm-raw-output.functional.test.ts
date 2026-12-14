// A VM turn's raw output record at each hop: the trailing frame's checks, the bounded reader that
// owns the connection after the terminal frame, and each endpoint's send and receipt of it.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createConnection, createServer as createNetServer, type Socket } from 'node:net'
import { Duplex } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { Frames, frameLimit, protocol } from '#/agents/shared-vm/frames.ts'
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
import { serveGuestTurn } from '#/agents/shared-vm/guest-turn.ts'
import { isolatedToolTurnAt } from '#/agents/shared-vm/tool-client.ts'
import { serveWorkerTurn } from '#/agents/shared-vm/worker-turn.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/turn-error.ts'
import type { nativeTurn } from '#/agents/shared-vm/native-turn.ts'
import {
  bridgeFixture,
  closes,
  coordinatorContext,
  coordinatorTurn,
  frameBytes,
  guestManifest,
  guestOptions,
  guestRoot,
  pairedGuestSocket,
  toolWorkerListening,
  wire,
  HOST_BUDGET,
  HOST_CAPTURE,
} from '#test/support/vm-hops.ts'
import { detailClock, publicationBarrier } from '#test/support/detail-clock.ts'
import { frameLimitFailure } from '#test/support/frame-limit.ts'
import { testScope } from '#test/support/test-scope.ts'
import { describe } from 'node:test'

describe('shared-vm-raw-output', () => {
  function capture(text = 'hello'): RawOutputCaptureDto {
    const bytes = Buffer.byteLength(text)
    return {
      stdout: {
        text,
        bytes_read: bytes,
        bytes_kept: bytes,
        bytes_omitted: 0,
        bytes_refused: 0,
        lines_read: 1,
        lines_omitted: 0,
      },
      stderr: { text: '', bytes_read: 0, bytes_kept: 0, bytes_omitted: 0, bytes_refused: 0 },
      redactions: 0,
      incomplete: false,
    }
  }

  const withheld: RawOutputCaptureDto = {
    ...capture(''),
    stdout: { ...capture('').stdout, bytes_read: 5 },
    withheld: 'credentials_unestablished',
  }

  const claude = { provider: 'claude', authentication: 'subscription' } as const
  const codex = { provider: 'codex', authentication: 'subscription' } as const

  /** The fixed events a run logs, in order. */
  async function dropEvents(run: () => Promise<unknown>) {
    const events: Record<string, unknown>[] = []
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      const text = String(chunk)
      if (text.includes('"raw_output_dropped"')) {
        events.push(JSON.parse(text) as Record<string, unknown>)
        return true
      }
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stderr.write
    // Raw output events go through their sink; here it writes them where this helper reads.
    const restoreWriter = rawOutputEvents.useWriter((line, done) => {
      process.stderr.write(line)
      done(true)
    })
    try {
      await run()
    } finally {
      restoreWriter()
      process.stderr.write = write
    }
    return events
  }

  function handshake(t: TestContext, value: '1' | undefined) {
    const before = process.env.INTAKE_VM_RAW_OUTPUT_HANDSHAKE
    if (value === undefined) {
      delete process.env.INTAKE_VM_RAW_OUTPUT_HANDSHAKE
    } else {
      process.env.INTAKE_VM_RAW_OUTPUT_HANDSHAKE = value
    }
    t.after(() => {
      if (before === undefined) {
        delete process.env.INTAKE_VM_RAW_OUTPUT_HANDSHAKE
      } else {
        process.env.INTAKE_VM_RAW_OUTPUT_HANDSHAKE = before
      }
    })
  }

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

  /**
   * A native turn that leaves `record` in its sink, finalized after `delayMs`, then ends with
   * `error` or done.
   */
  function leaves(
    record: RawOutputCaptureDto | undefined,
    error?: Error,
    delayMs = 0,
  ): typeof nativeTurn {
    return async (context) => {
      if (record) {
        const finalized = new Promise<RawOutputCaptureDto>((resolve) =>
          setTimeout(() => resolve(record), delayMs),
        )
        context.rawOutput?.collect({ provider: 'claude', finalize: () => finalized })
      }
      if (error) {
        throw error
      }
    }
  }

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

  /** The guest's command for a direct API-key turn, as the coordinator sends it. */
  function directCommand(rawOutput?: Record<string, unknown>) {
    return {
      protocol,
      attemptId: randomUUID(),
      lineage: randomUUID(),
      turn: '1',
      manifest: guestManifest('shared-vm-agent/1', 'claude'),
      text: 'Opening',
      instructions: 'Rules',
      tools: [],
      ...(rawOutput ? { raw_output: rawOutput } : {}),
    }
  }

  test('the guest offers the trailer and sends it after the final frame when asked', async (t) => {
    const scope = testScope(t)
    for (const [name, asked] of [
      ['asked', true],
      ['not asked', false],
    ] as const) {
      const root = await guestRoot(scope)
      const turn = await pairedGuestSocket(scope, root)
      // TODO(#717): started outside the scope; a failed assertion before its await leaves it unjoined.
      const serving = serveGuestTurn(turn.socket, {
        ...guestOptions(scope, root),
        runNative: leaves(capture(), new NativeSessionError('agent_turn_failed')),
      })
      const greeting = await turn.coordinator.frame()
      assert.equal(greeting.raw_output, true, name)
      turn.coordinator.send(directCommand(asked ? { cutoff_ms: 10_000 } : undefined))
      assert.deepEqual(await turn.coordinator.frame(), { failure: 'agent_turn_failed' }, name)
      if (asked) {
        assert.deepEqual(await turn.coordinator.frame(), { raw_output: capture() }, name)
      }
      assert.deepEqual(await turn.coordinator.end(), Buffer.alloc(0), name)
      await serving
    }
  })

  test('a probe of a turn asked for its trailer matches the journaled command, and sends none', async (t) => {
    const scope = testScope(t)
    const clock = detailClock(t, scope, { trailerTimers: true })
    const root = await guestRoot(scope)
    const command = directCommand()
    // The turn models a coordinator that sends no time left, so its guest doesn't wait for the
    // record: the probe starts only once the record is at its final name.
    const barrier = publicationBarrier(scope)
    // Produced together: a line over the frame limit, through the real child and recorder
    // (tests/support/frame-limit.ts), and the record they keep for it.
    const { cause, record } = await frameLimitFailure()
    const failed = new NativeSessionError('agent_turn_failed', { cause })
    const first = await pairedGuestSocket(scope, root)
    const serving = serveGuestTurn(first.socket, {
      ...guestOptions(scope, root),
      runNative: leaves(record, failed),
      journalFiles: barrier.files,
    })
    scope.start(serving)
    await first.coordinator.frame()
    first.coordinator.send({ ...command, raw_output: { cutoff_ms: 10_000 } })
    const final = { failure: 'agent_turn_failed', cause: 'agent_frame_capacity' }
    assert.deepEqual(await first.coordinator.frame(), final)
    assert.deepEqual(await first.coordinator.frame(), { raw_output: record })
    await serving
    // The guest didn't wait for its record, so the test does, failing if it never appears.
    await barrier.published()
    // The coordinator's recovery probe resends the command it recorded, with no cutoff.
    const second = await pairedGuestSocket(scope, root)
    const probing = serveGuestTurn(second.socket, guestOptions(scope, root))
    scope.start(probing)
    await second.coordinator.frame()
    second.coordinator.send({ inspectTerminal: command, ...HOST_BUDGET })
    assert.deepEqual(await second.coordinator.frame(), {
      terminalOutcome: 'agent_turn_failed',
      cause: 'agent_frame_capacity',
    })
    assert.deepEqual(await second.coordinator.end(), Buffer.alloc(0))
    await probing
    // Only the first delivery's capture wait, held to the clock; the probe takes no record.
    assert.deepEqual(
      clock.trailerTimers.map(({ origin }) => origin),
      ['guest take'],
    )
  })

  test('a command replayed to its completed entry runs no turn and sends no trailer', async (t) => {
    const scope = testScope(t)
    // The first delivery's guest waits for its record, as its timer can't run; the replay's read
    // ends by its own I/O.
    const clock = detailClock(t, scope, { trailerTimers: true })
    const root = await guestRoot(scope)
    const command = { ...directCommand(), raw_output: HOST_CAPTURE }
    // Produced together: a line over the frame limit, through the real child and recorder
    // (tests/support/frame-limit.ts), and the record they keep for it.
    const { cause, record } = await frameLimitFailure()
    const failed = new NativeSessionError('agent_turn_failed', { cause })
    const first = await pairedGuestSocket(scope, root)
    const serving = serveGuestTurn(first.socket, {
      ...guestOptions(scope, root),
      runNative: leaves(record, failed),
    })
    scope.start(serving)
    await first.coordinator.frame()
    first.coordinator.send({ ...command, ...HOST_BUDGET })
    const final = { failure: 'agent_turn_failed', cause: 'agent_frame_capacity' }
    assert.deepEqual(await first.coordinator.frame(), final)
    assert.deepEqual(await first.coordinator.frame(), { raw_output: record })
    await serving

    // The same negotiated command again, with a live cutoff, finds the journal entry. The guest
    // turns a provider's error into an ordinary failure, so the count, kept outside the provider,
    // is what shows it never ran; were it run, it would leave a record to take.
    let invocations = 0
    const again = await pairedGuestSocket(scope, root)
    const replaying = serveGuestTurn(again.socket, {
      ...guestOptions(scope, root),
      runNative: async (...args) => {
        invocations += 1
        return leaves(record, failed)(...args)
      },
    })
    scope.start(replaying)
    await again.coordinator.frame()
    again.coordinator.send({ ...command, ...HOST_BUDGET })
    assert.deepEqual(await again.coordinator.frame(), final)
    assert.deepEqual(await again.coordinator.end(), Buffer.alloc(0))
    await replaying
    assert.equal(invocations, 0, 'the provider is not run again')
    // Only the first delivery's capture wait, held to the clock; the replay takes no record.
    assert.deepEqual(
      clock.trailerTimers.map(({ origin }) => origin),
      ['guest take'],
    )
  })

  test('the coordinator asks a guest that offers it, settles at once and keeps the trailer', async (t) => {
    const scope = testScope(t)
    const fixture = await bridgeFixture(scope)
    for (const [name, offers, sends] of [
      ['offered and sent', true, true],
      ['offered, never sent', true, false],
      ['not offered', false, false],
    ] as const) {
      const peer = await fixture.guest(false, 'claude', offers ? { raw_output: true } : {})
      const sink = new RawOutputSink(performance.now() + 10_000)
      const running = fixture.bridge
        .driver(coordinatorTurn, { ...coordinatorContext('claude'), rawOutput: sink })
        .then(
          () => undefined,
          (error: unknown) => error,
        )
      const command = await peer.frames.read()
      assert.equal('raw_output' in command, offers, name)
      if (offers) {
        const cutoff = (command.raw_output as { cutoff_ms: number }).cutoff_ms
        assert.ok(cutoff > 8_000 && cutoff <= 10_000, name)
      }
      await peer.frames.send({ failure: 'agent_turn_failed' })
      // The outcome comes from the final frame alone, before any trailer.
      assert.ok((await running) instanceof NativeSessionError, name)
      if (sends) {
        await peer.frames.send({ raw_output: capture() })
      }
      const started = performance.now()
      assert.deepEqual(await sink.take(), sends ? capture() : undefined, name)
      assert.ok(performance.now() - started < 1_000, name)
      await closes(peer.socket)
    }
  })

  test("the runner's routine abort after the result leaves the trailer to arrive", async (t) => {
    const scope = testScope(t)
    const fixture = await bridgeFixture(scope)
    const peer = await fixture.guest(false, 'claude', { raw_output: true })
    const sink = new RawOutputSink(performance.now() + 10_000)
    const control = new AbortController()
    const running = fixture.bridge.driver(coordinatorTurn, {
      ...coordinatorContext('claude'),
      signal: control.signal,
      rawOutput: sink,
    })
    await peer.frames.read()
    await peer.frames.send({ done: true })
    await running
    // As the runner does once it has classified the result (session-runner.ts, `turnControl`).
    control.abort()
    await peer.frames.send({ raw_output: capture() })
    assert.deepEqual(await sink.take(), capture())
  })

  test('the cutoff is the time left when the command is sent, after the child is recorded', async (t) => {
    const scope = testScope(t)
    const fixture = await bridgeFixture(scope)
    const peer = await fixture.guest(false, 'claude', { raw_output: true })
    const sink = new RawOutputSink(performance.now() + 10_000)
    const running = fixture.bridge
      .driver(coordinatorTurn, {
        ...coordinatorContext('claude'),
        rawOutput: sink,
        recordChild: () => new Promise((resolve) => setTimeout(resolve, 1_000)),
      })
      .catch(() => undefined)
    const command = await peer.frames.read()
    const left = (command.raw_output as { cutoff_ms: number }).cutoff_ms
    assert.ok(left <= 9_000, `${left} ms left`)
    // The recorded command, which a recovery probe resends, carries no cutoff.
    await peer.frames.send({ done: true })
    await running
  })

  test('a turn settled from the journal has no record', async (t) => {
    const scope = testScope(t)
    const fixture = await bridgeFixture(scope)
    const peer = await fixture.guest(true, 'claude', { raw_output: true })
    const sink = new RawOutputSink(performance.now() + 10_000)
    const running = fixture.bridge
      .driver(coordinatorTurn, { ...coordinatorContext('claude'), rawOutput: sink })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    const command = await peer.frames.read()
    const prober = await fixture.guest(true, 'claude', { raw_output: true })
    peer.socket.destroy()
    const probe = await prober.frames.read()
    assert.equal('raw_output' in (probe.inspectTerminal as Record<string, unknown>), false)
    assert.equal(command.attemptId, (probe.inspectTerminal as Record<string, unknown>).attemptId)
    await prober.frames.send({ terminalOutcome: 'done' })
    await prober.frames.send({ raw_output: capture() })
    assert.equal(await running, undefined)
    assert.equal(await sink.take(), undefined)
  })

  test('text from a Codex subscription turn is dropped at both receivers, the outcome unchanged', async (t) => {
    const scope = testScope(t)
    handshake(t, '1')
    const worker = await toolWorkerListening(
      scope,
      () => leaves(capture(), new NativeSessionError('agent_turn_failed'), 100),
      'codex',
      true,
    )
    const atGuest = new RawOutputSink(performance.now() + 10_000)
    const guestEvents = await dropEvents(async () => {
      const ended = await isolatedToolTurnAt(worker.socketPath)(
        {
          manifest: guestManifest('shared-vm-agent/3', 'codex'),
          identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
          cwd: '/unused',
          signal: AbortSignal.timeout(10_000),
          rawOutput: atGuest,
        },
        { text: 'Opening', instructions: 'Rules', tools: [] },
        async () => ({}),
      ).then(
        () => undefined,
        (error: unknown) => error,
      )
      assert.ok(ended instanceof NativeSessionError)
      assert.equal(await atGuest.take(), undefined)
    })
    await worker.running
    assert.deepEqual(
      guestEvents.map(({ hop, reason }) => ({ hop, reason })),
      [{ hop: 'worker', reason: 'withheld_route' }],
    )

    const fixture = await bridgeFixture(scope)
    const peer = await fixture.guest(false, 'codex', { raw_output: true })
    const atCoordinator = new RawOutputSink(performance.now() + 10_000)
    const coordinatorEvents = await dropEvents(async () => {
      const running = fixture.bridge.driver(coordinatorTurn, {
        ...coordinatorContext('codex'),
        rawOutput: atCoordinator,
      })
      await peer.frames.read()
      await peer.frames.send({ done: true })
      await running
      await peer.frames.send({ raw_output: capture() })
      assert.equal(await atCoordinator.take(), undefined)
    })
    assert.deepEqual(
      coordinatorEvents.map(({ hop, reason }) => ({ hop, reason })),
      [{ hop: 'final', reason: 'withheld_route' }],
    )
  })

  test('the guest sends its final frame before finalizing, and a coordinator that shuts down drops the record', async (t) => {
    const scope = testScope(t)
    const root = await guestRoot(scope)
    const turn = await pairedGuestSocket(scope, root)
    // TODO(#717): started outside the scope; a failed assertion before its await leaves it unjoined.
    const serving = serveGuestTurn(turn.socket, {
      ...guestOptions(scope, root),
      // Finalization takes longer than the whole test may.
      runNative: leaves(capture(), new NativeSessionError('agent_turn_failed'), 30_000),
    })
    await turn.coordinator.frame()
    turn.coordinator.send(directCommand({ cutoff_ms: 60_000 }))
    const started = performance.now()
    assert.deepEqual(await turn.coordinator.frame(), { failure: 'agent_turn_failed' })
    assert.ok(performance.now() - started < 1_000, 'the final frame waits for no finalization')
    turn.close()
    await serving
    assert.ok(performance.now() - started < 2_000, 'the guest ends without its record')
  })

  test("a worker shutting down during the coordinator's wait keeps the failure and drops the record", async (t) => {
    const scope = testScope(t)
    const fixture = await bridgeFixture(scope)
    const peer = await fixture.guest(false, 'claude', { raw_output: true })
    const sink = new RawOutputSink(performance.now() + 10_000)
    const shutdown = new AbortController()
    const running = fixture.bridge
      .driver(coordinatorTurn, {
        ...coordinatorContext('claude'),
        signal: shutdown.signal,
        rawOutput: sink,
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    await peer.frames.read()
    await peer.frames.send({ failure: 'agent_turn_failed' })
    const error = await running
    // The worker's shutdown aborts the turn and cancels the capture (session-runner.ts), while
    // the guest sends no trailer.
    const discarded = performance.now()
    shutdown.abort()
    sink.discard()
    await closes(peer.socket)
    assert.ok(performance.now() - discarded < 200, 'the reader closes the connection at once')
    assert.ok(error instanceof NativeSessionError)
    assert.equal(error.code, 'agent_turn_failed')
    assert.equal(await sink.take(), undefined)
  })

  test('a turn whose resume is unavailable keeps its outcome and its record across both hops', async (t) => {
    const scope = testScope(t)
    handshake(t, '1')
    const worker = await toolWorkerListening(
      scope,
      () => leaves(capture(), new SessionResumeUnavailable(), 100),
      'claude',
      true,
    )
    const atGuest = new RawOutputSink(performance.now() + 10_000)
    const ended = await isolatedToolTurnAt(worker.socketPath)(
      {
        manifest: guestManifest('shared-vm-agent/3', 'claude'),
        identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
        cwd: '/unused',
        signal: AbortSignal.timeout(10_000),
        rawOutput: atGuest,
      },
      { text: 'Opening', instructions: 'Rules', tools: [] },
      async () => ({}),
    ).then(
      () => undefined,
      (error: unknown) => error,
    )
    assert.ok(ended instanceof SessionResumeUnavailable)
    assert.deepEqual(await atGuest.take(), capture())
    await worker.running

    const root = await guestRoot(scope)
    const turn = await pairedGuestSocket(scope, root)
    // TODO(#717): started outside the scope; a failed assertion before its await leaves it unjoined.
    const serving = serveGuestTurn(turn.socket, {
      ...guestOptions(scope, root),
      runNative: leaves(capture(), new SessionResumeUnavailable()),
    })
    await turn.coordinator.frame()
    turn.coordinator.send(directCommand({ cutoff_ms: 10_000 }))
    assert.equal((await turn.coordinator.frame()).failure, 'resume_unavailable')
    assert.deepEqual(await turn.coordinator.frame(), { raw_output: capture() })
    await serving
  })

  test("a delayed command counts against each hop's cutoff", async (t) => {
    const scope = testScope(t)
    // The record is ready 200 ms into the turn; the command arrives 300 ms into a 400 ms budget.
    handshake(t, '1')
    const worker = await toolWorkerListening(
      scope,
      () => leaves(capture(), undefined, 200),
      'claude',
      true,
    )
    const socket = scope.socket(createConnection(worker.socketPath))
    await once(socket, 'connect')
    const frames = new Frames(socket)
    await new Promise((resolve) => setTimeout(resolve, 300))
    await frames.send({
      manifest: guestManifest('shared-vm-agent/3', 'claude'),
      identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
      opening: { text: 'Opening', instructions: 'Rules', tools: [] },
      raw_output: { cutoff_ms: 400 },
    })
    assert.equal((await frames.read()).outcome, 'done')
    await assert.rejects(frames.read(), 'the worker sends no trailer past its cutoff')
    await worker.running

    const root = await guestRoot(scope)
    const turn = await pairedGuestSocket(scope, root)
    // TODO(#717): started outside the scope; a failed assertion before its await leaves it unjoined.
    const serving = serveGuestTurn(turn.socket, {
      ...guestOptions(scope, root),
      runNative: leaves(capture(), undefined, 200),
    })
    await turn.coordinator.frame()
    await new Promise((resolve) => setTimeout(resolve, 300))
    turn.coordinator.send(directCommand({ cutoff_ms: 400 }))
    assert.deepEqual(await turn.coordinator.frame(), { done: true })
    assert.deepEqual(await turn.coordinator.end(), Buffer.alloc(0), 'no trailer past its cutoff')
    await serving
  })

  // PR-E task 7.4: no trailer is read, and no record taken, ahead of the outcome.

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
