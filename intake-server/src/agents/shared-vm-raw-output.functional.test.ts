// A VM turn's raw output record at each hop: the trailing frame's checks, the bounded reader that
// owns the connection after the terminal frame, and each endpoint's send and receipt of it.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { RawOutputSink } from '#/agents/raw-output.ts'
import { serveGuestTurn } from '#/agents/shared-vm/guest-turn.ts'
import { isolatedToolTurnAt } from '#/agents/shared-vm/tool-client.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/turn-error.ts'
import {
  bridgeFixture,
  coordinatorContext,
  coordinatorTurn,
  guestOptions,
  GUEST_CREDENTIAL,
  guestRoot,
  pairedGuestSocket,
  HOST_BUDGET,
  HOST_CAPTURE,
} from '#test/support/vm-hops.ts'
import { closes, guestManifest, toolWorkerListening } from '#test/support/vm-wire.ts'
import { detailClock, publicationBarrier } from '#test/support/detail-clock.ts'
import { frameLimitFailure } from '#test/support/frame-limit.ts'
import { testScope } from '#test/support/test-scope.ts'
import { capture, dropEvents, handshake, leaves } from '#test/support/raw-output-fixtures.ts'

describe('shared-vm-raw-output', () => {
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
      credential: GUEST_CREDENTIAL,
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
      const peerOffer = await fixture.guest(false, 'claude', offers ? { raw_output: true } : {})
      const sink = new RawOutputSink(performance.now() + 10_000)
      const running = fixture.bridge
        .driver(coordinatorTurn, { ...coordinatorContext('claude'), rawOutput: sink })
        .then(
          () => undefined,
          (error: unknown) => error,
        )
      const peer = await peerOffer.greeted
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
    const peerOffer = await fixture.guest(false, 'claude', { raw_output: true })
    const sink = new RawOutputSink(performance.now() + 10_000)
    const control = new AbortController()
    const running = fixture.bridge.driver(coordinatorTurn, {
      ...coordinatorContext('claude'),
      signal: control.signal,
      rawOutput: sink,
    })
    const peer = await peerOffer.greeted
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
    const peerOffer = await fixture.guest(false, 'claude', { raw_output: true })
    const sink = new RawOutputSink(performance.now() + 10_000)
    const running = fixture.bridge
      .driver(coordinatorTurn, {
        ...coordinatorContext('claude'),
        rawOutput: sink,
        recordChild: () => new Promise((resolve) => setTimeout(resolve, 1_000)),
      })
      .catch(() => undefined)
    const peer = await peerOffer.greeted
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
    const peerOffer = await fixture.guest(true, 'claude', { raw_output: true })
    const sink = new RawOutputSink(performance.now() + 10_000)
    const running = fixture.bridge
      .driver(coordinatorTurn, { ...coordinatorContext('claude'), rawOutput: sink })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    const peer = await peerOffer.greeted
    const command = await peer.frames.read()
    const proberOffer = await fixture.guest(true, 'claude', { raw_output: true })
    peer.socket.destroy()
    const prober = await proberOffer.greeted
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
    const peerOffer = await fixture.guest(false, 'codex', { raw_output: true })
    const atCoordinator = new RawOutputSink(performance.now() + 10_000)
    const coordinatorEvents = await dropEvents(async () => {
      const running = fixture.bridge.driver(coordinatorTurn, {
        ...coordinatorContext('codex'),
        rawOutput: atCoordinator,
      })
      const peer = await peerOffer.greeted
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
    const peerOffer = await fixture.guest(false, 'claude', { raw_output: true })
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
    const peer = await peerOffer.greeted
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
})
