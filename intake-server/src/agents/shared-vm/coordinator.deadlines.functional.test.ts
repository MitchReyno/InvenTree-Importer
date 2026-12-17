import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { assert, test, describe, vi } from 'vitest'
import { deferred, testCleanup, type TestHooks } from '@invimport/test-kit'
import { freePort, until } from '@invimport/test-kit/io'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as connectTls, type TLSSocket } from 'node:tls'
import type { Pool, PoolClient } from 'pg'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { Frames } from '#/agents/shared-vm/frames.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { COMMAND_PROTOCOL, COMMAND_FRAME_LIMIT } from './credentials/credential-command.ts'
import { CATALOG_PROTOCOL, CATALOG_FRAME_BYTES } from './model-catalog.ts'
import { STATUS_PROTOCOL, STATUS_FRAME_LIMIT } from './provider-status.ts'
import {
  credentialCommandServer,
  openMessage,
  sealMessage,
} from '#/agents/credentials/credential-command-channel.ts'

useSystemClock()

describe('coordinator-deadlines', () => {
  const versionId = '0123456789abcdef0123456789abcdef'
  const revision = '11111111-1111-4111-8111-111111111111'
  const defaultFact = { epoch: versionId, generation: 0, version_id: null }

  async function scratch(t: TestHooks) {
    const root = await mkdtemp(join(tmpdir(), 'coordinator-deadlines-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    return root
  }

  async function connectServicePeer(
    t: TestHooks,
    root: string,
    port: number,
    greeting: Record<string, unknown>,
  ): Promise<{ socket: TLSSocket; frames: Frames }> {
    const tlsOptions = await pairing(join(root, 'bench-guest'))
    const socket = connectTls({
      ...tlsOptions,
      host: '127.0.0.1',
      port,
      servername: 'bench-coordinator',
    })
    socket.on('error', () => socket.destroy())
    testCleanup(t).after(() => socket.destroy())
    await once(socket, 'secureConnect')
    const frames = new Frames(socket)
    // The coordinator admits a service peer by storing its `Frames` in a peer map; wait for that.
    let admitted = 0
    const set = Map.prototype.set
    const admission = vi.spyOn(Map.prototype, 'set').mockImplementation(function (
      this: Map<unknown, unknown>,
      key,
      value,
    ) {
      if (value instanceof Frames && value !== frames) {
        admitted += 1
      }
      return set.call(this, key, value)
    })
    try {
      await frames.send(greeting)
      await until(
        'the coordinator admits the peer',
        () => admitted,
        (count) => count > 0,
      )
    } finally {
      admission.mockRestore()
    }
    return { socket, frames }
  }

  test('catalogue and provider-status within_ms round down fractional monotonic budgets and send zero frames when exhausted', async (t) => {
    const root = await scratch(t)
    const port = await freePort()
    const time = manualClock(100.7, 1_767_225_600_000)
    useClock(t, time.clock)

    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
      protectedHosts: [],
    })
    testCleanup(t).after(() => bridge.close())

    // Start modelCatalog before peer connects, then step by a fractional delta so remaining budget
    // is fractional when the peer arrives (20_000 - 35.4 - 100 = 19_864.6 -> Math.floor = 19_864).
    const catalogRead = bridge.modelCatalog('claude', versionId)
    const catalogPeer = await connectServicePeer(t, root, port, {
      ready: CATALOG_PROTOCOL,
      provider: 'claude',
    })
    time.stepNow(10.4)
    time.advance(25)
    const catalogReq = await catalogPeer.frames.read(CATALOG_FRAME_BYTES)
    assert.strictEqual(typeof catalogReq.within_ms, 'number')
    assert.strictEqual(Number.isSafeInteger(catalogReq.within_ms), true)
    assert.strictEqual(catalogReq.within_ms, 19_864)
    await catalogPeer.frames.send(
      {
        model_catalog: {
          version_id: versionId,
          source: 'api',
          cli_version: null,
          // As `answerRequest` in `shared-vm/model-catalog.ts` sends it: `anthropicModelPages` keeps at least one page.
          raw: [
            {
              data: [
                {
                  type: 'model',
                  id: 'claude-opus-5-5',
                  display_name: 'Claude Opus 5.5',
                  created_at: '2026-10-01T00:00:00Z',
                  max_tokens: 128_000,
                },
              ],
              has_more: false,
              first_id: 'claude-opus-5-5',
              last_id: 'claude-opus-5-5',
            },
          ],
        },
      },
      CATALOG_FRAME_BYTES,
    )
    const catalogResult = await catalogRead
    assert.strictEqual(catalogResult.kind, 'read')

    const statusPeer = await connectServicePeer(t, root, port, {
      ready: STATUS_PROTOCOL,
      provider: 'claude',
    })
    const codexStatusPeer = await connectServicePeer(t, root, port, {
      ready: STATUS_PROTOCOL,
      provider: 'codex',
    })

    // Provider status with fractional remaining budget (workDeadline - now = 1_500.6 ms -> 1_400 ms).
    const fractionalDeadline = time.clock.now() + 1_500.6
    const statusRead = bridge.providerStatus(5_000, false, fractionalDeadline)
    const [claudeReq, codexReq] = await Promise.all([
      statusPeer.frames.read(STATUS_FRAME_LIMIT),
      codexStatusPeer.frames.read(STATUS_FRAME_LIMIT),
    ])
    assert.strictEqual(Number.isSafeInteger(claudeReq.within_ms), true)
    assert.strictEqual(claudeReq.within_ms, 1_400)
    assert.strictEqual(Number.isSafeInteger(codexReq.within_ms), true)
    assert.strictEqual(codexReq.within_ms, 1_400)
    await Promise.all([
      statusPeer.frames.send(
        {
          provider_status: {
            provider: 'claude',
            state: 'not_saved',
            revision,
            version_id: null,
            default: defaultFact,
          },
        },
        STATUS_FRAME_LIMIT,
      ),
      codexStatusPeer.frames.send(
        {
          provider_status: {
            provider: 'codex',
            state: 'signed_out',
            age_ms: 0,
            refreshing: false,
            version_id: null,
            default: defaultFact,
          },
        },
        STATUS_FRAME_LIMIT,
      ),
    ])
    const statusResult = await statusRead
    assert.strictEqual(statusResult.claude.state, 'not_saved')
    assert.strictEqual(statusResult.codex.state, 'signed_out')

    // Exhausted workDeadline (stepNow crosses deadline between calculation and bridge entry):
    // must return timeout immediately with zero status frames sent to the ready peer.
    let unexpectedStatusFrames = 0
    const watchStatus = statusPeer.frames.read(STATUS_FRAME_LIMIT).then(
      () => {
        unexpectedStatusFrames += 1
      },
      () => {},
    )
    const expiredDeadline = time.clock.now() + 100
    time.stepNow(100)
    const exhausted = await bridge.providerStatus(100, false, expiredDeadline)
    assert.deepEqual(exhausted.claude, { state: 'unknown', reason: 'timeout' })
    assert.deepEqual(exhausted.codex, { state: 'unknown', reason: 'timeout' })
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
    assert.strictEqual(unexpectedStatusFrames, 0)
    statusPeer.socket.destroy()
    await watchStatus
  })

  test('providerStatus coalesced waiters bound their own wait by their own workDeadline without cancelling the shared read', async (t) => {
    const root = await scratch(t)
    const port = await freePort()
    const time = manualClock(1_000, 1_767_225_600_000)
    useClock(t, time.clock)

    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
      protectedHosts: [],
    })
    testCleanup(t).after(() => bridge.close())

    const claudePeer = await connectServicePeer(t, root, port, {
      ready: STATUS_PROTOCOL,
      provider: 'claude',
    })
    const codexPeer = await connectServicePeer(t, root, port, {
      ready: STATUS_PROTOCOL,
      provider: 'codex',
    })

    const longWaiter = bridge.providerStatus(5_000, false, time.clock.now() + 5_000)
    const shortWaiter = bridge.providerStatus(500, false, time.clock.now() + 500)

    const [claudeReq, codexReq] = await Promise.all([
      claudePeer.frames.read(STATUS_FRAME_LIMIT),
      codexPeer.frames.read(STATUS_FRAME_LIMIT),
    ])
    assert.strictEqual(claudeReq.status, true)
    assert.strictEqual(codexReq.status, true)

    // Advance past the short waiter's deadline: short waiter times out, shared read stays alive.
    time.advance(500)
    const shortResult = await shortWaiter
    assert.deepEqual(shortResult.claude, { state: 'unknown', reason: 'timeout' })
    assert.deepEqual(shortResult.codex, { state: 'unknown', reason: 'timeout' })

    // Shared read completes before the long waiter's deadline and delivers the real status.
    await Promise.all([
      claudePeer.frames.send(
        {
          provider_status: {
            provider: 'claude',
            state: 'not_saved',
            revision,
            version_id: null,
            default: defaultFact,
          },
        },
        STATUS_FRAME_LIMIT,
      ),
      codexPeer.frames.send(
        {
          provider_status: {
            provider: 'codex',
            state: 'signed_out',
            age_ms: 0,
            refreshing: false,
            version_id: null,
            default: defaultFact,
          },
        },
        STATUS_FRAME_LIMIT,
      ),
    ])
    const longResult = await longWaiter
    assert.strictEqual(longResult.claude.state, 'not_saved')
    assert.strictEqual(longResult.codex.state, 'signed_out')
  })

  test('exchangeCommand enforces workDeadline across entry, peer acquisition, deferred write, post-send reply and channel acceptance', async (t) => {
    const root = await scratch(t)
    const port = await freePort()
    const time = manualClock(1_000, 1_767_225_600_000)
    useClock(t, time.clock)

    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
      protectedHosts: [],
    })
    testCleanup(t).after(() => bridge.close())

    const command = {
      provider: 'codex' as const,
      action: 'poll_sign_in_hold' as const,
      login_id: 'be8d5568-670e-4618-a98a-557c7c7862d0',
      owner_id: '30000000-0000-4000-8000-000000000001',
    }

    // 1. stepNow() during peer acquisition with no peer -> proven zero-write service_unavailable.
    const acquireDeadline = time.clock.now() + 200
    const pendingAcquire = bridge.credentialCommand(command, 200, undefined, acquireDeadline)
    time.stepNow(200)
    time.advance(25)
    assert.deepEqual(await pendingAcquire, { provider: 'codex', outcome: 'service_unavailable' })

    // Connect a ready command peer.
    let peer = await connectServicePeer(t, root, port, {
      ready: COMMAND_PROTOCOL,
      provider: 'codex',
    })
    let framesSeen = 0
    const countFrames = (target: Frames) => {
      const watch = target.read(COMMAND_FRAME_LIMIT).then(
        (frame) => {
          framesSeen += 1
          return frame
        },
        () => undefined,
      )
      return watch
    }

    // 2. stepNow() between channel calculation and bridge entry with an available peer:
    // returns service_unavailable with zero guest frames, and channel accepts it within REPLY_MARGIN_MS.
    const watched = countFrames(peer.frames)
    const preEntryDeadline = time.clock.now() + 100
    time.stepNow(100)
    assert.deepEqual(await bridge.credentialCommand(command, 100, undefined, preEntryDeadline), {
      provider: 'codex',
      outcome: 'service_unavailable',
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
    assert.strictEqual(framesSeen, 0)

    // Verify credentialCommandServer accepts service_unavailable within the reserved REPLY_MARGIN_MS.
    const notified: string[] = []
    const fakeClient = {
      on: () => {},
      off: () => {},
      query: async (_sql: string, params?: unknown[]) => {
        if (params && typeof params[1] === 'string') {
          notified.push(params[1])
        }
        return { rows: [] }
      },
      release: () => {},
    } as unknown as PoolClient
    const fakePool = {
      connect: async () => fakeClient,
    } as unknown as Pool
    const binding = {
      actorId: 'actor-1',
      targetId: 'target-1',
      targetContextId: 'ctx-1',
      channelSecret: 'a'.repeat(64),
    }
    const server = credentialCommandServer(
      fakePool,
      binding,
      async (cmd, budgetMs, workDeadline) => {
        // Simulate event-loop stall crossing workDeadline before bridge entry, still inside REPLY_MARGIN_MS.
        time.stepNow(budgetMs + 10)
        return bridge.credentialCommand(cmd, budgetMs, undefined, workDeadline)
      },
    )
    const expiresAt = time.clock.epochMs() + 500
    const requestPayload = sealMessage(
      binding,
      {
        protocol: 'bench-credential-command/1',
        kind: 'request',
        id: randomUUID(),
        actor_id: binding.actorId,
        target_id: binding.targetId,
        target_context_id: binding.targetContextId,
        expires_at: expiresAt,
        // `pollCodexHold` sends every sign-in poll with its idempotency key.
        dispatch_key: '22222222-2222-4222-8222-222222222222',
      },
      { command },
    )
    server.receive(requestPayload)
    await server.close()
    assert.strictEqual(notified.length, 1)
    const opened = openMessage(binding, 'reply', notified[0])
    assert.deepEqual((opened?.body as { answer?: unknown } | undefined)?.answer, {
      provider: 'codex',
      outcome: 'service_unavailable',
    })
    assert.strictEqual(framesSeen, 0)

    // 3. Timely reply control before workDeadline succeeds on the still-healthy peer.
    const timelyPromise = bridge.credentialCommand(command, 500, undefined, time.clock.now() + 500)
    const timelyReq = await watched
    assert.ok(timelyReq && 'credential_command' in timelyReq)
    await peer.frames.send(
      {
        credential_answer: {
          provider: 'codex',
          outcome: 'disconnected',
          default: defaultFact,
        },
      },
      COMMAND_FRAME_LIMIT,
    )
    const timelyResult = await timelyPromise
    assert.strictEqual(timelyResult.outcome, 'disconnected')

    // 4. Post-send reply arriving at/after workDeadline before the timer fires returns timeout.
    const lateDeadline = time.clock.now() + 500
    const latePromise = bridge.credentialCommand(command, 500, undefined, lateDeadline)
    const lateReq = await peer.frames.read(COMMAND_FRAME_LIMIT)
    assert.ok('credential_command' in lateReq)
    time.stepNow(500)
    await peer.frames.send(
      {
        credential_answer: {
          provider: 'codex',
          outcome: 'disconnected',
          default: defaultFact,
        },
      },
      COMMAND_FRAME_LIMIT,
    )
    assert.deepEqual(await latePromise, { provider: 'codex', outcome: 'timeout' })

    // 5. Deferred socket write: once frames.send starts, expiry returns timeout (not service_unavailable).
    peer = await connectServicePeer(t, root, port, {
      ready: COMMAND_PROTOCOL,
      provider: 'codex',
    })
    const gate = deferred<void>()
    const taken = deferred<void>()
    const origSend = Frames.prototype.send
    let intercepted = false
    vi.spyOn(Frames.prototype, 'send').mockImplementation(function (this: Frames, ...args) {
      if (
        !intercepted &&
        args[0] &&
        typeof args[0] === 'object' &&
        'credential_command' in args[0]
      ) {
        intercepted = true
        taken.resolve()
        return gate.promise.then(() => origSend.apply(this, args))
      }
      return origSend.apply(this, args)
    })
    try {
      const writeDeadline = time.clock.now() + 200
      const pendingWrite = bridge.credentialCommand(command, 200, undefined, writeDeadline)
      await taken.promise
      // Advance clock so timer fires while frames.send is still pending.
      time.advance(200)
      gate.reject(new Error('socket_closed'))
      assert.deepEqual(await pendingWrite, { provider: 'codex', outcome: 'timeout' })
    } finally {
      vi.restoreAllMocks()
    }
  })

  test('exchangeCommand armDeadline rounds up with Math.ceil and rearms on early-firing clocks', async (t) => {
    const root = await scratch(t)
    const port = await freePort()
    const base = manualClock(1_000.2, 1_767_225_600_000)
    const delays: number[] = []
    let firedEarly = false
    useClock(t, {
      ...base.clock,
      after(ms, fire, options) {
        delays.push(ms)
        if (!firedEarly && ms === 101) {
          firedEarly = true
          // Fire 0.5 ms early so armDeadline must rearm for Math.ceil(0.5) === 1 ms.
          return base.clock.after(100, fire, options)
        }
        return base.clock.after(ms, fire, options)
      },
    })

    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
      protectedHosts: [],
    })
    testCleanup(t).after(() => bridge.close())

    const peer = await connectServicePeer(t, root, port, {
      ready: COMMAND_PROTOCOL,
      provider: 'codex',
    })
    delays.length = 0

    const deadline = base.clock.now() + 100.5
    const pending = bridge.credentialCommand(
      {
        provider: 'codex',
        action: 'poll_sign_in_hold',
        login_id: 'be8d5568-670e-4618-a98a-557c7c7862d0',
        owner_id: '30000000-0000-4000-8000-000000000001',
      },
      100.5,
      undefined,
      deadline,
    )
    const req = await peer.frames.read(COMMAND_FRAME_LIMIT)
    assert.ok('credential_command' in req)

    // Advance 100 ms: early timer fires at 1_100.2 (< 1_100.7) and rearms for 1 ms.
    base.advance(100)
    assert.deepEqual(delays, [101, 1])

    // Reply arrives just before deadline (still at 1_100.2 < 1_100.7) and is accepted!
    await peer.frames.send(
      {
        credential_answer: {
          provider: 'codex',
          outcome: 'disconnected',
          default: defaultFact,
        },
      },
      COMMAND_FRAME_LIMIT,
    )
    const result = await pending
    assert.strictEqual(result.outcome, 'disconnected')
  })
})
