import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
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
import type { SessionDriverContext } from '#/agents/session/session-runner.service.ts'
import type { TurnChild } from '#/agents/session/slots.service.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { captureLogs, type CapturedLogs } from '#test/support/logs.ts'

useSystemClock()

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

  async function bridgeFixture(t: TestHooks) {
    const root = await mkdtemp(join(tmpdir(), 'turn-capacity-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    const port = await freePort()
    const log = captureLogs(t)
    const bridge = await startSessionBridge(
      join(root, 'bench-coordinator'),
      port,
      { protectedHosts: [] },
      undefined,
      undefined,
      TIMING,
    )
    testCleanup(t).after(() => bridge.close())
    return { root, port, bridge, log }
  }

  /** The version the guests' keeper mounts for `go default`. */
  const VERSION = 'f'.repeat(32)

  /**
   * The guest a relay starts on `lane` once the coordinator has written its start line: TLS over
   * the lane's own connection, greeting with the lane the keeper resolved (`keeper.mjs`,
   * `resolveSelector`; `guest-turn.ts`, the greeting's `lane`).
   */
  async function startedGuest(
    t: TestHooks,
    root: string,
    lane: Awaited<ReturnType<typeof offer>>,
    extra: Record<string, unknown> = {},
  ) {
    await until(() => lane.received().endsWith('\n'), 'the coordinator asks for the guest')
    const selector = lane.received().slice('go '.length, -1)
    lane.socket.removeAllListeners('data')
    const socket: TLSSocket = connect({
      ...(await pairing(join(root, 'bench-guest'))),
      socket: lane.socket,
      servername: 'bench-coordinator',
    })
    testCleanup(t).after(() => socket.destroy())
    await once(socket, 'secureConnect')
    const frames = new Frames(socket)
    const probe = selector === 'probe'
    await frames.send({
      ...CLAUDE_TOOL_GUEST,
      lane: {
        selector,
        route: lane.provider,
        version_id: probe ? null : VERSION,
        run_id: randomUUID(),
        credential_missing: false,
      },
      ...extra,
    })
    return { socket, frames }
  }

  /** A relay lane's offer for tool turns; resolves with what the coordinator wrote back. */
  async function offer(t: TestHooks, port: number, provider = 'claude') {
    const socket = netConnect(port, '127.0.0.1')
    testCleanup(t).after(() => socket.destroy())
    await once(socket, 'connect')
    socket.write(`bench-lane/2 ${provider} subscription tools\n`)
    let received = ''
    socket.on('data', (bytes) => {
      received += bytes.toString('latin1')
    })
    return { socket, provider, received: () => received }
  }

  /** A guest offered on its own lane; `greeted` resolves once a turn or probe has started it. */
  async function guest(
    t: TestHooks,
    root: string,
    port: number,
    extra: Record<string, unknown> = {},
  ) {
    const lane = await offer(t, port)
    const greeted = startedGuest(t, root, lane, extra)
    greeted.catch(() => undefined)
    return { lane, greeted }
  }

  function claudeManifest(profile: 'shared-vm-agent/1' | 'shared-vm-agent/4', provider = 'claude') {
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
    const offered = await guest(t, root, port)
    const firstControl = new AbortController()
    const first = context(claudeManifest('shared-vm-agent/4'), firstControl.signal)
    const running = bridge.driver(turn, first.value).catch((error: unknown) => error)
    const peer = await offered.greeted
    // The first turn has the only connection once its command arrives, and its start is done.
    await peer.frames.read()
    await peer.frames.send({ provider: { providerSessionId: 'p', actualModel: 'haiku' } })

    const second = context(claudeManifest('shared-vm-agent/4'), new AbortController().signal)
    await expect(bridge.driver(turn, second.value)).rejects.toThrow(SessionCapacityUnavailable)
    // It sent nothing, so it recorded nothing.
    assert.deepEqual(second.children, [])
    firstControl.abort()
    bridge.close()
    await running
  })

  test('a tool turn whose route has no connection fails with agent_vm_unavailable', async (t) => {
    const { bridge } = await bridgeFixture(t)
    const turnContext = context(claudeManifest('shared-vm-agent/4'), new AbortController().signal)
    await expect(bridge.driver(turn, turnContext.value)).rejects.toSatisfy(
      (value) =>
        ((error: unknown) =>
          error instanceof NativeSessionError && error.code === 'agent_vm_unavailable')(value) ===
        true,
    )
    assert.deepEqual(turnContext.children, [])
  })

  test('a synthetic manifest has no route: its turn is refused and its old command never confirmed', async (t) => {
    const { bridge } = await bridgeFixture(t)
    const manifest = { profile_id: 'synthetic-session/1' } as SessionDriverContext['manifest']
    const turnContext = context(manifest, new AbortController().signal)
    await expect(bridge.driver(turn, turnContext.value)).rejects.toThrow('runner_profile_refused')
    assert.deepEqual(turnContext.children, [])
    const unhurried = new AbortController().signal
    assert.strictEqual(await bridge.confirmReaped(JSON.stringify({ manifest }), unhurried), false)
  })

  test('an API key turn without tools whose route has no connection fails with agent_vm_unavailable', async (t) => {
    const { bridge } = await bridgeFixture(t)
    const manifest = {
      profile_id: 'shared-vm-agent/1',
      agent: { provider: 'claude', authentication: 'api_key', model: 'claude-opus-5-5' },
    } as SessionDriverContext['manifest']
    const turnContext = context(manifest, new AbortController().signal)
    await expect(bridge.driver(turn, turnContext.value)).rejects.toSatisfy(
      (value) =>
        ((error: unknown) =>
          error instanceof NativeSessionError && error.code === 'agent_vm_unavailable')(value) ===
        true,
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
    testCleanup(t).after(() => unsubscribe('net.server.socket', onAccepted))
    const offered = await guest(t, root, port)
    const turnContext = context(claudeManifest('shared-vm-agent/4'), new AbortController().signal)
    const recorded = turnContext.value.recordChild!
    let received = false
    // The guest leaves after the command is recorded and before it is sent. The recording returns
    // only once the coordinator's side of the connection has closed, which follows its TLS socket's
    // destruction.
    turnContext.value.recordChild = async (child) => {
      await recorded(child)
      const peer = await offered.greeted
      // The guest's TLS runs over its lane's connection, which the coordinator accepted.
      const coordinatorSide = accepted.get(peer.socket.localPort!)
      assert.ok(coordinatorSide, "The test sees the coordinator's side of the guest connection")
      const closed = once(coordinatorSide, 'close')
      peer.socket.end()
      await closed
    }
    const running = bridge.driver(turn, turnContext.value)
    const peer = await offered.greeted
    void peer.frames.read().then(
      () => {
        received = true
      },
      () => {},
    )
    await expect(running).rejects.toSatisfy(
      (value) =>
        ((error: unknown) =>
          error instanceof NativeSessionError && error.code === 'agent_vm_unavailable')(value) ===
        true,
    )
    assert.strictEqual(turnContext.children.length, 1)
    assert.strictEqual(received, false, 'Nothing reached the guest')
  })

  test('a subscription turn without tools and no connection still needs a sign-in', async (t) => {
    const { bridge } = await bridgeFixture(t)
    const turnContext = context(claudeManifest('shared-vm-agent/1'), new AbortController().signal)
    await expect(bridge.driver(turn, turnContext.value)).rejects.toSatisfy(
      (value) =>
        ((error: unknown) =>
          error instanceof NativeSessionError && error.code === 'agent_login_required')(value) ===
        true,
    )
  })

  /** A turn on a guest of its own lane that greets with `extra`, run to its end. */
  async function completedTurn(
    t: TestHooks,
    fixture: Awaited<ReturnType<typeof bridgeFixture>>,
    extra: Record<string, unknown> = {},
  ) {
    const offered = await guest(t, fixture.root, fixture.port, extra)
    const running = fixture.bridge.driver(
      turn,
      context(claudeManifest('shared-vm-agent/4'), new AbortController().signal).value,
    )
    const peer = await offered.greeted
    await peer.frames.read()
    await peer.frames.send({ done: true })
    await running
  }

  test('the coordinator admits more than eight turn connections for one provider', async (t) => {
    const { root, port, bridge } = await bridgeFixture(t)
    const peers = []
    const runs = []
    for (let index = 0; index < 12; index++) {
      // Each turn holds its connection once its provider has started.
      const offered = await guest(t, root, port)
      runs.push(
        bridge.driver(
          turn,
          context(claudeManifest('shared-vm-agent/4'), new AbortController().signal).value,
        ),
      )
      const peer = await offered.greeted
      await peer.frames.read()
      await peer.frames.send(IDENTITY)
      peers.push(peer)
    }
    await delay(500)
    assert.deepEqual(
      peers.map((peer) => peer.socket.destroyed),
      peers.map(() => false),
    )
    for (const peer of peers) {
      await peer.frames.send({ done: true })
    }
    await Promise.all(runs)
  })

  test('the VM turn capacity follows the memory the latest guest reports', async (t) => {
    const fixture = await bridgeFixture(t)
    // Nothing reported yet: one turn at a time.
    assert.strictEqual(fixture.bridge.turnCapacity(), 1)
    await completedTurn(t, fixture, { memoryBytes: 4 * 1024 ** 3 })
    assert.strictEqual(fixture.bridge.turnCapacity(), 3)
    // An older guest reports none, so the VM is again taken to hold one.
    await completedTurn(t, fixture)
    assert.strictEqual(fixture.bridge.turnCapacity(), 1)
  })

  test('an offer for a route without a provider is closed unanswered', async (t) => {
    const { port } = await bridgeFixture(t)
    const socket = netConnect(port, '127.0.0.1')
    testCleanup(t).after(() => socket.destroy())
    let received = ''
    socket.on('data', (bytes) => {
      received += bytes.toString('latin1')
    })
    socket.on('error', () => undefined)
    socket.write('bench-lane/2 none none plain\n')
    await until(() => socket.destroyed, 'the coordinator closes the offer')
    assert.strictEqual(received, '')
  })

  test('a lane offer gets its guest only once a turn needs one', async (t) => {
    const { root, port, bridge } = await bridgeFixture(t)
    const lane = await offer(t, port)
    await delay(300)
    assert.strictEqual(lane.received(), '')

    const control = new AbortController()
    const turnContext = context(claudeManifest('shared-vm-agent/4'), control.signal)
    const running = bridge.driver(turn, turnContext.value).catch((error: unknown) => error)
    const deadline = Date.now() + 3000
    while (lane.received() !== 'go default\n') {
      assert.ok(Date.now() < deadline, lane.received())
      await delay(25)
    }
    // The guest the relay starts speaks TLS on the same connection and gets the turn's command.
    const started = await startedGuest(t, root, lane)
    const command = await started.frames.read()
    assert.strictEqual(command.attemptId, turnContext.value.identity.attemptId)
    await started.frames.send({ done: true })
    assert.strictEqual(await running, undefined)
  })

  test('a second turn starts its guest only once the first is admitted', async (t) => {
    const { root, port, bridge } = await bridgeFixture(t)
    const lanes = [await offer(t, port), await offer(t, port)]
    const controls = [new AbortController(), new AbortController()]
    const runs = controls.map((control) =>
      bridge
        .driver(turn, context(claudeManifest('shared-vm-agent/4'), control.signal).value)
        .catch((error: unknown) => error),
    )
    // One lane is started for the first turn; the second turn waits at the gate meanwhile.
    await until(() => lanes.some((lane) => lane.received() !== ''), 'a guest is asked for')
    const [leadingLane, otherLane] = lanes[0].received() !== '' ? lanes : [lanes[1], lanes[0]]
    const leading = await startedGuest(t, root, leadingLane)
    await leading.frames.read()
    await delay(500)
    assert.strictEqual(otherLane.received(), '')
    await leading.frames.send({ provider: { providerSessionId: 'p', actualModel: 'haiku' } })
    const other = await startedGuest(t, root, otherLane)
    await Promise.race([other.frames.read(), delay(2000).then(() => assert.fail('late command'))])
    for (const peer of [leading, other]) {
      await peer.frames.send({ done: true })
    }
    assert.deepEqual(await Promise.all(runs), [undefined, undefined])
  })

  test('a guest still starting when its turn gives up is stopped', async (t) => {
    const { port, bridge } = await bridgeFixture(t)
    const lane = await offer(t, port)
    const control = new AbortController()
    const turnContext = context(claudeManifest('shared-vm-agent/4'), control.signal)
    const running = bridge.driver(turn, turnContext.value).catch((error: unknown) => error)
    while (lane.received() !== 'go default\n') {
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
    const offered = await guest(t, root, port)
    const holding = bridge
      .driver(
        turn,
        context(claudeManifest('shared-vm-agent/4'), new AbortController().signal).value,
      )
      .catch((error: unknown) => error)
    const first = await offered.greeted
    await first.frames.read()
    // The first turn's start holds the gate; the second waits for it.
    const waiting = bridge
      .driver(
        turn,
        context(claudeManifest('shared-vm-agent/4'), new AbortController().signal).value,
      )
      .catch((error: unknown) => error)
    await delay(200)
    bridge.close()
    assert.ok((await waiting) instanceof SessionCapacityUnavailable)
    await holding
  })

  test('a greeting the coordinator refuses leaves the VM capacity as it was', async (t) => {
    const fixture = await bridgeFixture(t)
    await completedTurn(t, fixture, { memoryBytes: 4 * 1024 ** 3 })
    assert.strictEqual(fixture.bridge.turnCapacity(), 3)
    // An older tool supervisor without the turn policy is refused after it greets.
    const offered = await guest(t, fixture.root, fixture.port, {
      turnPolicy: false,
      memoryBytes: 2 * 1024 ** 3,
    })
    const running = fixture.bridge
      .driver(
        turn,
        context(claudeManifest('shared-vm-agent/4'), new AbortController().signal).value,
      )
      .catch((error: unknown) => error)
    const refused = await offered.greeted
    await once(refused.socket, 'close')
    assert.strictEqual(fixture.bridge.turnCapacity(), 3)
    await running
  })

  test('a relay whose guests all fail before greeting is unavailable, not busy', async (t) => {
    const { port, bridge } = await bridgeFixture(t)
    const lane = await offer(t, port)
    const turnContext = context(claudeManifest('shared-vm-agent/4'), new AbortController().signal)
    const running = bridge.driver(turn, turnContext.value).catch((error: unknown) => error)
    while (lane.received() !== 'go default\n') {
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
      .driver(turn, context(claudeManifest('shared-vm-agent/4'), control.signal).value)
      .catch((error: unknown) => error)
    while (first.received() !== 'go default\n') {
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
          context(claudeManifest('shared-vm-agent/4', provider), new AbortController().signal)
            .value,
        )
        .catch((error: unknown) => error)
      const outcome = await waiting
      assert.ok(
        outcome instanceof SessionCapacityUnavailable,
        `${provider}: ${outcome instanceof NativeSessionError ? outcome.code : String(outcome)}`,
      )
      assert.strictEqual(next.received(), '', provider)
    }
  })

  test('a guest that never greets within the wait is unavailable, not busy', async (t) => {
    const { port, bridge } = await bridgeFixture(t)
    const lane = await offer(t, port)
    const turnContext = context(claudeManifest('shared-vm-agent/4'), new AbortController().signal)
    // The relay accepts go and keeps the connection open, but its guest never speaks.
    const error = await bridge.driver(turn, turnContext.value).catch((caught: unknown) => caught)
    assert.strictEqual(lane.received(), 'go default\n')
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

  /** The timing records in the coordinator's log, by event. */
  function timingEvents(log: CapturedLogs) {
    return (event: string) =>
      log.records.filter(
        (record): record is TimingRecord =>
          TIMING_EVENTS.has(String(record.event)) && record.event === event,
      )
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
    const { bridge, log } = await bridgeFixture(t)
    const events = timingEvents(log)
    const turnContext = context(claudeManifest('shared-vm-agent/4'), new AbortController().signal)
    await expect(bridge.driver(turn, turnContext.value)).rejects.toThrow(NativeSessionError)
    assert.strictEqual(events('vm_turn_acquiring').length, 1)
    assert.deepEqual(events('vm_turn_admitted'), [])
  })

  test('a retried turn is admitted under its own sample, with a probe in between', async (t) => {
    const { root, port, bridge, log } = await bridgeFixture(t)
    const events = timingEvents(log)
    const manifest = claudeManifest('shared-vm-agent/4')
    await expect(
      bridge.driver(turn, context(manifest, new AbortController().signal).value),
    ).rejects.toThrow(NativeSessionError)
    // A removal probe starts a guest of its own between the two tries.
    const probing = await guest(t, root, port)
    const proof = bridge.confirmReaped(JSON.stringify({ manifest }), AbortSignal.timeout(3000))
    const probed = await probing.greeted
    await probed.frames.read()
    await probed.frames.send({ terminalOutcome: 'worker_removed' })
    assert.strictEqual(await proof, true)
    assert.strictEqual(probing.lane.received(), 'go probe\n')

    const retrying = await guest(t, root, port)
    const running = bridge.driver(turn, context(manifest, new AbortController().signal).value)
    const retried = await retrying.greeted
    await retried.frames.read()
    await retried.frames.send(IDENTITY)
    await retried.frames.read()
    await retried.frames.send({ done: true })
    await running

    const [first, second] = events('vm_turn_acquiring')
    assert.notStrictEqual(first.sample_id, second.sample_id)
    const admitted = events('vm_turn_admitted')
    assert.strictEqual(admitted.length, 1)
    assert.strictEqual(admitted[0].sample_id, second.sample_id)
    assert.strictEqual(admitted[0].route, 'claude:tools')
    assert.strictEqual(admitted[0].peer, `127.0.0.1:${retried.socket.localPort}`)
    // Started for this try, after it began looking.
    assert.strictEqual(admitted[0].was_idle, false)
    assert.strictEqual(admitted[0].started_by, 'this_attempt')
    assert.ok(admitted[0].at_ms >= second.at_ms)
  })

  test('an effort frame before the session frame admits the turn once, at the effort frame', async (t) => {
    const { root, port, bridge, log } = await bridgeFixture(t)
    const events = timingEvents(log)
    const offered = await guest(t, root, port)
    const manifest = claudeManifest('shared-vm-agent/4')
    ;(manifest.agent as Record<string, unknown>).effort = 'high'
    const running = bridge.driver(
      { ...turn, onEffortSent: async () => {} } as SessionTurn,
      context(manifest, new AbortController().signal).value,
    )
    const peer = await offered.greeted
    await peer.frames.read()
    await peer.frames.send({ sentEffort: 'high' })
    await peer.frames.read()
    assert.strictEqual(events('vm_turn_admitted').length, 1)
    await peer.frames.send(IDENTITY)
    await peer.frames.read()
    await peer.frames.send({ done: true })
    await running
    assert.strictEqual(events('vm_turn_admitted').length, 1)
  })

  test("a probe's guest is closed when the probe gives up, not handed to a waiting turn", async (t) => {
    const { port, bridge, log } = await bridgeFixture(t)
    const events = timingEvents(log)
    const probeLane = await offer(t, port)
    const manifest = claudeManifest('shared-vm-agent/4')
    const probing = new AbortController()
    const proof = bridge.confirmReaped(JSON.stringify({ manifest }), probing.signal)
    await until(() => probeLane.received() === 'go probe\n', 'the probe asks for a guest')
    const running = bridge
      .driver(turn, context(manifest, new AbortController().signal).value)
      .catch((error: unknown) => error)
    await until(() => events('vm_turn_acquiring').length === 1, 'the turn is waiting')
    // The probe gives up before its guest greets: it mounts no credential, so no turn may use it.
    const closed = once(probeLane.socket, 'close')
    probing.abort()
    assert.strictEqual(await proof, false)
    await closed
    // A lane the turn could start arrives meanwhile.
    const turnLane = await offer(t, port)
    // Its stop holds back other starts while its containers may still be going, so the turn goes
    // back to the queue having sent nothing.
    assert.ok((await running) instanceof SessionCapacityUnavailable)
    assert.strictEqual(turnLane.received(), '')
    assert.deepEqual(events('vm_turn_admitted'), [])
    assert.deepEqual(
      events('vm_guest_go').map((go) => go.asked_by),
      ['probe'],
    )
  })

  test('a turn admitted on the guest it asked for names itself as the starter', async (t) => {
    const { root, port, bridge, log } = await bridgeFixture(t)
    const events = timingEvents(log)
    const lane = await offer(t, port)
    const running = bridge.driver(
      turn,
      context(claudeManifest('shared-vm-agent/4'), new AbortController().signal).value,
    )
    await until(() => lane.received() === 'go default\n', 'the turn asks for a guest')
    const started = await startedGuest(t, root, lane)
    await started.frames.read()
    await started.frames.send(IDENTITY)
    await started.frames.read()
    await started.frames.send({ done: true })
    await running

    const [acquiring] = events('vm_turn_acquiring')
    const [go] = events('vm_guest_go')
    assert.strictEqual(go.asked_by, 'turn')
    assert.strictEqual(go.sample_id, acquiring.sample_id)
    const [admitted] = events('vm_turn_admitted')
    assert.strictEqual(admitted.started_by, 'this_attempt')
    assert.strictEqual(admitted.sample_id, acquiring.sample_id)
  })
})
