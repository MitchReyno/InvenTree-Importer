import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { connect, type TLSSocket } from 'node:tls'
import { connect as netConnect, type Socket } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { SessionCapacityUnavailable, type SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'
import type { TurnChild } from '#/agents/session/slots.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { describe } from 'node:test'

describe('shared-vm-turn-capacity', () => {
  /** A tool-capable Claude guest's greeting, as the paired supervisor sends it. */
  const CLAUDE_TOOL_GUEST = {
    ready: protocol,
    reapProof: true,
    terminalProbe: true,
    builtinTools: true,
    evidenceFiles: true,
    evidenceRelease: 1,
    turnPolicy: true,
    claudeSubscription: true,
    codexSubscription: false,
    providerStatus: true,
    modelCatalog: true,
  }

  /** Short waits, so a test needn't sit out a tool turn's 45 s. */
  const TIMING = {
    toolWorkerPeerWaitMs: 1500,
    peerWaitMs: 1500,
    startupHoldMs: 5000,
    startupWaitMs: 5000,
    startedIdleMs: 1000,
  }

  async function bridgeFixture(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), 'turn-capacity-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    const port = await freePort()
    const bridge = await startSessionBridge(
      join(root, 'bench-coordinator'),
      port,
      { protectedHosts: [] },
      undefined,
      undefined,
      TIMING,
    )
    t.after(() => bridge.close())
    return { root, port, bridge }
  }

  /**
   * A paired guest connection that has greeted, as a relay lane's guest does: on its own
   * connection, or on `transport`, a lane offer the coordinator asked for its guest.
   */
  async function guest(
    t: TestContext,
    root: string,
    port: number,
    extra: Record<string, unknown> = {},
    transport?: Socket,
  ) {
    const socket: TLSSocket = connect({
      ...(await pairing(join(root, 'bench-guest'))),
      ...(transport ? { socket: transport } : { port, host: '127.0.0.1' }),
      servername: 'bench-coordinator',
    })
    t.after(() => socket.destroy())
    await once(socket, 'secureConnect')
    const frames = new Frames(socket)
    await frames.send({ ...CLAUDE_TOOL_GUEST, ...extra })
    return { socket, frames }
  }

  /** A relay lane's offer for Claude tool turns; resolves with what the coordinator wrote back. */
  async function offer(t: TestContext, port: number, provider = 'claude') {
    const socket = netConnect(port, '127.0.0.1')
    t.after(() => socket.destroy())
    await once(socket, 'connect')
    socket.write(`bench-lane/1 ${provider} tools\n`)
    let received = ''
    socket.on('data', (bytes) => {
      received += bytes.toString('latin1')
    })
    return { socket, received: () => received }
  }

  function claudeManifest(profile: 'shared-vm-agent/1' | 'shared-vm-agent/3', provider = 'claude') {
    return {
      profile_id: profile,
      agent: { provider, authentication: 'subscription', model: 'haiku' },
    } as unknown as SessionDriverContext['manifest']
  }

  const turn = {
    instructions: 'i',
    text: 't',
    tools: [],
    toolUrl: 'http://127.0.0.1:1',
    capability: 'c',
    onStarted: async () => {},
  } as unknown as SessionTurn

  function context(manifest: SessionDriverContext['manifest'], signal: AbortSignal) {
    const children: TurnChild[] = []
    const value: SessionDriverContext = {
      identity: {
        attemptId: '00000000-0000-4000-8000-000000000001',
        turn: '1',
        lineage: '00000000-0000-4000-8000-000000000002',
      },
      manifest,
      cwd: '/unused',
      signal,
      recordChild: async (child) => {
        children.push(child)
      },
    }
    return { value, children }
  }

  test('a turn whose route has only busy connections is put back in the queue', async (t) => {
    const { root, port, bridge } = await bridgeFixture(t)
    const peer = await guest(t, root, port)
    const firstControl = new AbortController()
    const first = context(claudeManifest('shared-vm-agent/3'), firstControl.signal)
    const running = bridge.driver(turn, first.value).catch((error: unknown) => error)
    // The first turn has the only connection once its command arrives, and its start is done.
    await peer.frames.read()
    await peer.frames.send({ provider: { providerSessionId: 'p', actualModel: 'haiku' } })

    const second = context(claudeManifest('shared-vm-agent/3'), new AbortController().signal)
    await assert.rejects(bridge.driver(turn, second.value), SessionCapacityUnavailable)
    // It sent nothing, so it recorded nothing.
    assert.deepEqual(second.children, [])
    firstControl.abort()
    bridge.close()
    await running
  })

  test('a tool turn whose route has no connection fails with agent_vm_unavailable', async (t) => {
    const { bridge } = await bridgeFixture(t)
    const turnContext = context(claudeManifest('shared-vm-agent/3'), new AbortController().signal)
    await assert.rejects(
      bridge.driver(turn, turnContext.value),
      (error: unknown) =>
        error instanceof NativeSessionError && error.code === 'agent_vm_unavailable',
    )
    assert.deepEqual(turnContext.children, [])
  })

  test('a turn without tools or a subscription whose route has no connection fails with agent_vm_unavailable', async (t) => {
    const { bridge } = await bridgeFixture(t)
    const manifest = { profile_id: 'synthetic-session/1' } as SessionDriverContext['manifest']
    const turnContext = context(manifest, new AbortController().signal)
    await assert.rejects(
      bridge.driver(turn, turnContext.value),
      (error: unknown) =>
        error instanceof NativeSessionError && error.code === 'agent_vm_unavailable',
    )
    assert.deepEqual(turnContext.children, [])
  })

  test('a claimed connection that closes before the command is sent fails with agent_vm_unavailable', async (t) => {
    const { root, port, bridge } = await bridgeFixture(t)
    // The coordinator's own side of each connection, so the test can wait for it to close.
    const accepted = new Map<number, Socket>()
    const onAccepted = (message: unknown) => {
      const socket = (message as { socket: Socket }).socket
      if (socket.remotePort) {
        accepted.set(socket.remotePort, socket)
      }
    }
    subscribe('net.server.socket', onAccepted)
    t.after(() => unsubscribe('net.server.socket', onAccepted))
    const peer = await guest(t, root, port)
    const coordinatorSide = accepted.get(peer.socket.localPort!)
    assert.ok(coordinatorSide, "The test sees the coordinator's side of the guest connection")
    const turnContext = context(claudeManifest('shared-vm-agent/3'), new AbortController().signal)
    const recorded = turnContext.value.recordChild!
    let received = false
    void peer.frames.read().then(
      () => {
        received = true
      },
      () => {},
    )
    // The guest leaves after the command is recorded and before it is sent. The recording returns
    // only once the coordinator's side of the connection has closed, which follows its TLS socket's
    // destruction.
    turnContext.value.recordChild = async (child) => {
      await recorded(child)
      const closed = once(coordinatorSide, 'close')
      peer.socket.end()
      await closed
    }
    await assert.rejects(
      bridge.driver(turn, turnContext.value),
      (error: unknown) =>
        error instanceof NativeSessionError && error.code === 'agent_vm_unavailable',
    )
    assert.equal(turnContext.children.length, 1)
    assert.equal(received, false, 'Nothing reached the guest')
  })

  test('a subscription turn without tools and no connection still needs a sign-in', async (t) => {
    const { bridge } = await bridgeFixture(t)
    const turnContext = context(claudeManifest('shared-vm-agent/1'), new AbortController().signal)
    await assert.rejects(
      bridge.driver(turn, turnContext.value),
      (error: unknown) =>
        error instanceof NativeSessionError && error.code === 'agent_login_required',
    )
  })

  test('the coordinator admits more than eight turn connections for one provider', async (t) => {
    const { root, port } = await bridgeFixture(t)
    const peers = []
    for (let index = 0; index < 12; index++) {
      peers.push(await guest(t, root, port))
    }
    await delay(500)
    assert.deepEqual(
      peers.map((peer) => peer.socket.destroyed),
      peers.map(() => false),
    )
  })

  test('the VM turn capacity follows the memory the latest guest reports', async (t) => {
    const { root, port, bridge } = await bridgeFixture(t)
    // Nothing reported yet: one turn at a time.
    assert.equal(bridge.turnCapacity(), 1)
    await guest(t, root, port, { memoryBytes: 4 * 1024 ** 3 })
    await delay(200)
    assert.equal(bridge.turnCapacity(), 3)
    // An older guest reports none, so the VM is again taken to hold one.
    await guest(t, root, port)
    await delay(200)
    assert.equal(bridge.turnCapacity(), 1)
  })

  test('a lane offer gets its guest only once a turn needs one', async (t) => {
    const { root, port, bridge } = await bridgeFixture(t)
    const lane = await offer(t, port)
    await delay(300)
    assert.equal(lane.received(), '')

    const control = new AbortController()
    const turnContext = context(claudeManifest('shared-vm-agent/3'), control.signal)
    const running = bridge.driver(turn, turnContext.value).catch((error: unknown) => error)
    const deadline = Date.now() + 3000
    while (lane.received() !== 'go\n') {
      assert.ok(Date.now() < deadline, lane.received())
      await delay(25)
    }
    lane.socket.removeAllListeners('data')
    // The guest the relay starts speaks TLS on the same connection and gets the turn's command.
    const started = await guest(t, root, port, {}, lane.socket)
    const command = await started.frames.read()
    assert.equal(command.attemptId, turnContext.value.identity.attemptId)
    await started.frames.send({ done: true })
    assert.equal(await running, undefined)
  })

  test('a second turn reaches its guest only once the first is admitted', async (t) => {
    const { root, port, bridge } = await bridgeFixture(t)
    const first = await guest(t, root, port)
    const second = await guest(t, root, port)
    const controls = [new AbortController(), new AbortController()]
    const runs = controls.map((control) =>
      bridge
        .driver(turn, context(claudeManifest('shared-vm-agent/3'), control.signal).value)
        .catch((error: unknown) => error),
    )
    // Either guest may get the first command; the other must wait for its admission.
    let arrived = 0
    const commands = [first, second].map((peer) =>
      peer.frames.read().then(() => {
        arrived++
        return peer
      }),
    )
    const leading = await Promise.race(commands)
    await delay(500)
    assert.equal(arrived, 1)
    await leading.frames.send({ provider: { providerSessionId: 'p', actualModel: 'haiku' } })
    await Promise.race([Promise.all(commands), delay(2000).then(() => assert.fail('late command'))])
    for (const peer of [first, second]) {
      await peer.frames.send({ done: true })
    }
    assert.deepEqual(await Promise.all(runs), [undefined, undefined])
  })

  test('a guest still starting when its turn gives up is stopped', async (t) => {
    const { port, bridge } = await bridgeFixture(t)
    const lane = await offer(t, port)
    const control = new AbortController()
    const turnContext = context(claudeManifest('shared-vm-agent/3'), control.signal)
    const running = bridge.driver(turn, turnContext.value).catch((error: unknown) => error)
    while (lane.received() !== 'go\n') {
      await delay(25)
    }
    // Cancelled before its guest has greeted: no other waiter needs that guest.
    const closed = once(lane.socket, 'close')
    control.abort()
    await running
    await closed
  })

  test('closing the bridge puts a turn waiting to start back in the queue', async (t) => {
    const { root, port, bridge } = await bridgeFixture(t)
    const first = await guest(t, root, port)
    const holding = bridge
      .driver(
        turn,
        context(claudeManifest('shared-vm-agent/3'), new AbortController().signal).value,
      )
      .catch((error: unknown) => error)
    await first.frames.read()
    // The first turn's start holds the gate; the second waits for it.
    const waiting = bridge
      .driver(
        turn,
        context(claudeManifest('shared-vm-agent/3'), new AbortController().signal).value,
      )
      .catch((error: unknown) => error)
    await delay(200)
    bridge.close()
    assert.ok((await waiting) instanceof SessionCapacityUnavailable)
    await holding
  })

  test('a greeting the coordinator refuses leaves the VM capacity as it was', async (t) => {
    const { root, port, bridge } = await bridgeFixture(t)
    await guest(t, root, port, { memoryBytes: 4 * 1024 ** 3 })
    await delay(200)
    assert.equal(bridge.turnCapacity(), 3)
    // An older tool supervisor without the turn policy is refused after it greets.
    const refused = await guest(t, root, port, { turnPolicy: false, memoryBytes: 2 * 1024 ** 3 })
    await once(refused.socket, 'close')
    assert.equal(bridge.turnCapacity(), 3)
  })

  test('a relay whose guests all fail before greeting is unavailable, not busy', async (t) => {
    const { port, bridge } = await bridgeFixture(t)
    const lane = await offer(t, port)
    const turnContext = context(claudeManifest('shared-vm-agent/3'), new AbortController().signal)
    const running = bridge.driver(turn, turnContext.value).catch((error: unknown) => error)
    while (lane.received() !== 'go\n') {
      await delay(25)
    }
    // The guest the relay starts never greets: a missing runner image, say.
    lane.socket.destroy()
    const error = await running
    assert.ok(
      error instanceof NativeSessionError && error.code === 'agent_vm_unavailable',
      String(error),
    )
  })

  test('a guest stopped while starting holds back the next start on the VM', async (t) => {
    const { port, bridge } = await bridgeFixture(t)
    const first = await offer(t, port)
    const control = new AbortController()
    const cancelled = bridge
      .driver(turn, context(claudeManifest('shared-vm-agent/3'), control.signal).value)
      .catch((error: unknown) => error)
    while (first.received() !== 'go\n') {
      await delay(25)
    }
    control.abort()
    await cancelled
    // Lanes are offered while the first guest may still be starting containers on the VM, which
    // the other provider's turns share too.
    for (const provider of ['claude', 'codex']) {
      const next = await offer(t, port, provider)
      const waiting = bridge
        .driver(
          turn,
          context(claudeManifest('shared-vm-agent/3', provider), new AbortController().signal)
            .value,
        )
        .catch((error: unknown) => error)
      const outcome = await waiting
      assert.ok(
        outcome instanceof SessionCapacityUnavailable,
        `${provider}: ${outcome instanceof NativeSessionError ? outcome.code : String(outcome)}`,
      )
      assert.equal(next.received(), '', provider)
    }
  })

  test('a guest that never greets within the wait is unavailable, not busy', async (t) => {
    const { port, bridge } = await bridgeFixture(t)
    const lane = await offer(t, port)
    const turnContext = context(claudeManifest('shared-vm-agent/3'), new AbortController().signal)
    // The relay accepts go and keeps the connection open, but its guest never speaks.
    const error = await bridge.driver(turn, turnContext.value).catch((caught: unknown) => caught)
    assert.equal(lane.received(), 'go\n')
    assert.ok(
      error instanceof NativeSessionError && error.code === 'agent_vm_unavailable',
      String(error),
    )
  })

  type TimingRecord = Record<string, unknown> & { event: string; at_ms: number }

  const TIMING_EVENTS = new Set([
    'vm_guest_go',
    'vm_guest_greeted',
    'vm_turn_acquiring',
    'vm_turn_admitted',
  ])

  /** Collects the timing events the coordinator writes to standard error until the test ends. */
  function timingEvents(t: TestContext) {
    const events: TimingRecord[] = []
    const write = process.stderr.write
    const capture = (chunk: unknown, ...rest: unknown[]) => {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString()
      const record = text.startsWith('{"event":"vm_')
        ? (JSON.parse(text) as TimingRecord)
        : undefined
      if (record && TIMING_EVENTS.has(record.event)) {
        events.push(record)
        return true
      }
      return (write as (...args: unknown[]) => boolean).call(process.stderr, chunk, ...rest)
    }
    process.stderr.write = capture as typeof process.stderr.write
    t.after(() => {
      process.stderr.write = write
    })
    return (event: string) => events.filter((record) => record.event === event)
  }

  async function until(condition: () => boolean, what: string) {
    const deadline = Date.now() + 3000
    while (!condition()) {
      assert.ok(Date.now() < deadline, what)
      await delay(25)
    }
  }

  const IDENTITY = { provider: { providerSessionId: 'p', actualModel: 'haiku' } }

  test('a failed acquisition logs its wait and no admission', async (t) => {
    const events = timingEvents(t)
    const { bridge } = await bridgeFixture(t)
    const turnContext = context(claudeManifest('shared-vm-agent/3'), new AbortController().signal)
    await assert.rejects(bridge.driver(turn, turnContext.value), NativeSessionError)
    assert.equal(events('vm_turn_acquiring').length, 1)
    assert.deepEqual(events('vm_turn_admitted'), [])
  })

  test('a retried turn is admitted under its own sample, with a probe in between', async (t) => {
    const events = timingEvents(t)
    const { root, port, bridge } = await bridgeFixture(t)
    const manifest = claudeManifest('shared-vm-agent/3')
    await assert.rejects(
      bridge.driver(turn, context(manifest, new AbortController().signal).value),
      NativeSessionError,
    )
    // A removal probe claims a guest between the two tries.
    const probed = await guest(t, root, port)
    const proof = bridge.confirmReaped(JSON.stringify({ manifest }), AbortSignal.timeout(3000))
    await probed.frames.read()
    await probed.frames.send({ terminalOutcome: 'worker_removed' })
    assert.equal(await proof, true)

    const retried = await guest(t, root, port)
    // Its greeting is admitted, so it is idle when the retry starts looking.
    await delay(200)
    const running = bridge.driver(turn, context(manifest, new AbortController().signal).value)
    await retried.frames.read()
    await retried.frames.send(IDENTITY)
    await retried.frames.read()
    await retried.frames.send({ done: true })
    await running

    const [first, second] = events('vm_turn_acquiring')
    assert.notEqual(first.sample_id, second.sample_id)
    const admitted = events('vm_turn_admitted')
    assert.equal(admitted.length, 1)
    assert.equal(admitted[0].sample_id, second.sample_id)
    assert.equal(admitted[0].route, 'claude:tools')
    assert.equal(admitted[0].peer, `127.0.0.1:${retried.socket.localPort}`)
    assert.equal(admitted[0].was_idle, true)
    // It connected without a lane offer, as a relay from before offers does.
    assert.equal(admitted[0].started_by, 'older_relay')
    assert.ok(admitted[0].at_ms >= second.at_ms)
  })

  test('an effort frame before the session frame admits the turn once, at the effort frame', async (t) => {
    const events = timingEvents(t)
    const { root, port, bridge } = await bridgeFixture(t)
    const peer = await guest(t, root, port)
    const manifest = claudeManifest('shared-vm-agent/3')
    ;(manifest.agent as Record<string, unknown>).effort = 'high'
    const running = bridge.driver(
      { ...turn, onEffortSent: async () => {} } as SessionTurn,
      context(manifest, new AbortController().signal).value,
    )
    await peer.frames.read()
    await peer.frames.send({ sentEffort: 'high' })
    await peer.frames.read()
    assert.equal(events('vm_turn_admitted').length, 1)
    await peer.frames.send(IDENTITY)
    await peer.frames.read()
    await peer.frames.send({ done: true })
    await running
    assert.equal(events('vm_turn_admitted').length, 1)
  })

  test('a turn that waited for a probe-started guest names the probe as its starter', async (t) => {
    const events = timingEvents(t)
    const { root, port, bridge } = await bridgeFixture(t)
    const lane = await offer(t, port)
    const manifest = claudeManifest('shared-vm-agent/3')
    const probing = new AbortController()
    const proof = bridge.confirmReaped(JSON.stringify({ manifest }), probing.signal)
    await until(() => lane.received() === 'go\n', 'the probe asks for a guest')
    const running = bridge.driver(turn, context(manifest, new AbortController().signal).value)
    await until(() => events('vm_turn_acquiring').length === 1, 'the turn is waiting')
    // The probe gives up before the guest greets; the waiting turn takes the guest.
    probing.abort()
    assert.equal(await proof, false)
    lane.socket.removeAllListeners('data')
    const started = await guest(t, root, port, {}, lane.socket)
    await started.frames.read()
    await started.frames.send(IDENTITY)
    await started.frames.read()
    await started.frames.send({ done: true })
    await running

    const [go] = events('vm_guest_go')
    assert.equal(go.asked_by, 'probe')
    const [greeted] = events('vm_guest_greeted')
    assert.equal(greeted.launch_id, go.launch_id)
    assert.equal(greeted.peer, go.peer)
    const [admitted] = events('vm_turn_admitted')
    assert.equal(admitted.started_by, 'probe')
    assert.equal(admitted.launch_id, go.launch_id)
    assert.equal(admitted.was_idle, false)
    assert.ok(go.at_ms <= greeted.at_ms && greeted.at_ms <= admitted.at_ms)
  })

  test('a turn admitted on the guest it asked for names itself as the starter', async (t) => {
    const events = timingEvents(t)
    const { root, port, bridge } = await bridgeFixture(t)
    const lane = await offer(t, port)
    const running = bridge.driver(
      turn,
      context(claudeManifest('shared-vm-agent/3'), new AbortController().signal).value,
    )
    await until(() => lane.received() === 'go\n', 'the turn asks for a guest')
    lane.socket.removeAllListeners('data')
    const started = await guest(t, root, port, {}, lane.socket)
    await started.frames.read()
    await started.frames.send(IDENTITY)
    await started.frames.read()
    await started.frames.send({ done: true })
    await running

    const [acquiring] = events('vm_turn_acquiring')
    const [go] = events('vm_guest_go')
    assert.equal(go.asked_by, 'turn')
    assert.equal(go.sample_id, acquiring.sample_id)
    const [admitted] = events('vm_turn_admitted')
    assert.equal(admitted.started_by, 'this_attempt')
    assert.equal(admitted.sample_id, acquiring.sample_id)
  })
})
