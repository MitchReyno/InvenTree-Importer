// A VM turn's raw output record at each hop: the trailing frame's checks, the bounded reader that
// owns the connection after the terminal frame, and each endpoint's send and receipt of it.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createConnection, createServer as createNetServer, type Socket } from 'node:net'
import * as fs from 'node:fs/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import {
  awaitTrailer,
  readTrailer,
  receivedCutoff,
  trailerBytes,
  trailerSource,
  type TrailerDrop,
} from '#/agents/shared-vm/raw-output-trailer.ts'
import { RawOutputSink } from '#/agents/raw-output.ts'
import { serveGuestTurn } from '#/agents/shared-vm/guest-turn.ts'
import { commandDigest, type JournalFiles } from '#/agents/shared-vm/journal.ts'
import { isolatedToolTurnAt } from '#/agents/shared-vm/tool-client.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/turn-error.ts'
import type { nativeTurn } from '#/agents/shared-vm/native-turn.ts'
import {
  bridgeFixture,
  closes,
  coordinatorContext,
  coordinatorTurn,
  deferred,
  frameBytes,
  guestManifest,
  guestOptions,
  guestRoot,
  pairedGuestSocket,
  toolWorkerListening,
  wire,
} from './support/vm-hops.ts'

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
  try {
    await run()
  } finally {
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
    ['oversized', 'unreadable', (sender) => written(sender, Buffer.from([0x7f, 0xff, 0xff, 0xff]))],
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
      context.rawOutput?.collect(trailerSource('claude', finalized))
    }
    if (error) {
      throw error
    }
  }
}

test('the tool worker sends its trailer after the terminal frame, only under the handshake', async (t) => {
  for (const [name, env, offered, trailer] of [
    ['negotiated', '1', true, true],
    ['offered to a worker without the handshake', undefined, true, false],
    ['not offered', '1', false, false],
  ] as const) {
    handshake(t, env)
    const worker = await toolWorkerListening(
      t,
      () => leaves(capture(), new NativeSessionError('agent_turn_failed')),
      'claude',
    )
    const supervisor = createConnection(worker.socketPath)
    t.after(() => supervisor.destroy())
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
  for (const [name, workerSends, record] of [
    ['negotiated', true, capture()],
    ['an older worker sends none', false, undefined],
  ] as const) {
    handshake(t, '1')
    // An image without the label launches its worker without the handshake.
    const worker = await toolWorkerListening(
      t,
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
  for (const [name, asked] of [
    ['asked', true],
    ['not asked', false],
  ] as const) {
    const root = await guestRoot(t)
    const turn = await pairedGuestSocket(t, root)
    const serving = serveGuestTurn(turn.socket, {
      ...guestOptions(root),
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
  const root = await guestRoot(t)
  const command = directCommand()
  // Produced on this plain route: a line over the frame limit (child-lifecycle.ts:574).
  const failed = new NativeSessionError('agent_turn_failed', {
    cause: new NativeSessionError('agent_frame_capacity'),
  })
  const first = await pairedGuestSocket(t, root)
  const serving = serveGuestTurn(first.socket, {
    ...guestOptions(root),
    runNative: leaves(capture(), failed),
  })
  await first.coordinator.frame()
  first.coordinator.send({ ...command, raw_output: { cutoff_ms: 10_000 } })
  const final = { failure: 'agent_turn_failed', cause: 'agent_frame_capacity' }
  assert.deepEqual(await first.coordinator.frame(), final)
  assert.deepEqual(await first.coordinator.frame(), { raw_output: capture() })
  await serving
  // The coordinator's recovery probe resends the command it recorded, with no cutoff.
  const second = await pairedGuestSocket(t, root)
  const probing = serveGuestTurn(second.socket, guestOptions(root))
  await second.coordinator.frame()
  second.coordinator.send({ inspectTerminal: command })
  assert.deepEqual(await second.coordinator.frame(), {
    terminalOutcome: 'agent_turn_failed',
    cause: 'agent_frame_capacity',
  })
  assert.deepEqual(await second.coordinator.end(), Buffer.alloc(0))
  await probing
})

test('a command replayed to its completed entry runs no turn and sends no trailer', async (t) => {
  const root = await guestRoot(t)
  const command = { ...directCommand(), raw_output: { cutoff_ms: 10_000 } }
  // Produced on this plain route: a line over the frame limit (child-lifecycle.ts:574).
  const failed = new NativeSessionError('agent_turn_failed', {
    cause: new NativeSessionError('agent_frame_capacity'),
  })
  const first = await pairedGuestSocket(t, root)
  const serving = serveGuestTurn(first.socket, {
    ...guestOptions(root),
    runNative: leaves(capture(), failed),
  })
  await first.coordinator.frame()
  first.coordinator.send(command)
  const final = { failure: 'agent_turn_failed', cause: 'agent_frame_capacity' }
  assert.deepEqual(await first.coordinator.frame(), final)
  assert.deepEqual(await first.coordinator.frame(), { raw_output: capture() })
  await serving

  // The same negotiated command again, with a live cutoff, finds the journal entry.
  const again = await pairedGuestSocket(t, root)
  const replaying = serveGuestTurn(again.socket, {
    ...guestOptions(root),
    runNative: async () => {
      throw new Error('attempt to replay completed turn')
    },
  })
  await again.coordinator.frame()
  again.coordinator.send(command)
  assert.deepEqual(await again.coordinator.frame(), final)
  assert.deepEqual(await again.coordinator.end(), Buffer.alloc(0))
  await replaying
})

test("the guest's report and trailer don't wait for its detail record", async (t) => {
  const root = await guestRoot(t)
  const journalled = directCommand()
  const command = { ...journalled, raw_output: { cutoff_ms: 10_000 } }
  // Produced on this plain route: a line over the frame limit (child-lifecycle.ts:574).
  const failed = new NativeSessionError('agent_turn_failed', {
    cause: new NativeSessionError('agent_frame_capacity'),
  })
  // The record's publication starts after the outcome line is synced, and is held there.
  const held = deferred()
  let detailStarted = false
  const journalFiles: JournalFiles = {
    ...fs,
    open: async (file, flags, mode) => {
      if (/\.detail\.tmp-[0-9a-f]+$/.test(String(file))) {
        detailStarted = true
        await held.promise
      }
      return fs.open(file, flags, mode)
    },
  }
  const turn = await pairedGuestSocket(t, root)
  let served = false
  const serving = serveGuestTurn(turn.socket, {
    ...guestOptions(root),
    runNative: leaves(capture(), failed),
    journalFiles,
  }).then(() => {
    served = true
  })
  await turn.coordinator.frame()
  turn.coordinator.send(command)
  const final = { failure: 'agent_turn_failed', cause: 'agent_frame_capacity' }
  assert.deepEqual(await turn.coordinator.frame(), final)
  assert.deepEqual(await turn.coordinator.frame(), { raw_output: capture() })
  assert.deepEqual(await turn.coordinator.end(), Buffer.alloc(0))
  assert.ok(detailStarted, 'the record is publishing')
  assert.equal(served, false, 'the guest waits for the record before it finishes')
  held.resolve()
  await serving
  const entry = join(root, 'sessions', command.lineage, command.attemptId + '-1')
  assert.equal(
    await fs.readFile(entry + '.detail', 'utf8'),
    commandDigest(journalled) + '\n{"cause":"agent_frame_capacity"}\n',
  )
})

test('the coordinator asks a guest that offers it, settles at once and keeps the trailer', async (t) => {
  const fixture = await bridgeFixture(t)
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
  const fixture = await bridgeFixture(t)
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
  const fixture = await bridgeFixture(t)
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
  const fixture = await bridgeFixture(t)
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
  handshake(t, '1')
  const worker = await toolWorkerListening(
    t,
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

  const fixture = await bridgeFixture(t)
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
  const root = await guestRoot(t)
  const turn = await pairedGuestSocket(t, root)
  const serving = serveGuestTurn(turn.socket, {
    ...guestOptions(root),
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
  const fixture = await bridgeFixture(t)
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
  handshake(t, '1')
  const worker = await toolWorkerListening(
    t,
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

  const root = await guestRoot(t)
  const turn = await pairedGuestSocket(t, root)
  const serving = serveGuestTurn(turn.socket, {
    ...guestOptions(root),
    runNative: leaves(capture(), new SessionResumeUnavailable()),
  })
  await turn.coordinator.frame()
  turn.coordinator.send(directCommand({ cutoff_ms: 10_000 }))
  assert.equal((await turn.coordinator.frame()).failure, 'resume_unavailable')
  assert.deepEqual(await turn.coordinator.frame(), { raw_output: capture() })
  await serving
})

test("a delayed command counts against each hop's cutoff", async (t) => {
  // The record is ready 200 ms into the turn; the command arrives 300 ms into a 400 ms budget.
  handshake(t, '1')
  const worker = await toolWorkerListening(
    t,
    () => leaves(capture(), undefined, 200),
    'claude',
    true,
  )
  const socket = createConnection(worker.socketPath)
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

  const root = await guestRoot(t)
  const turn = await pairedGuestSocket(t, root)
  const serving = serveGuestTurn(turn.socket, {
    ...guestOptions(root),
    runNative: leaves(capture(), undefined, 200),
  })
  await turn.coordinator.frame()
  await new Promise((resolve) => setTimeout(resolve, 300))
  turn.coordinator.send(directCommand({ cutoff_ms: 400 }))
  assert.deepEqual(await turn.coordinator.frame(), { done: true })
  assert.deepEqual(await turn.coordinator.end(), Buffer.alloc(0), 'no trailer past its cutoff')
  await serving
})
