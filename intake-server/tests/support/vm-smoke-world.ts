import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { once } from 'node:events'
import { performance } from 'node:perf_hooks'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { processingFixture } from './processing.ts'
import { ownedResources } from './owned-resources.ts'
import { lotSession } from './sessions.ts'
import { singleProvider } from './agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import {
  runSessionTurn,
  type SessionDriver,
  type SessionRunnerDeps,
} from '#/agents/session/session-runner.ts'
import { startSessionBridge, type TurnTiming } from '#/agents/shared-vm/coordinator.ts'

/** The coordinator's defaults (`TURN_TIMING` in `coordinator.ts`, not exported). */
export const DEFAULT_TURN_TIMING: TurnTiming = {
  toolWorkerPeerWaitMs: 45_000,
  peerWaitMs: 15_000,
  startupHoldMs: 120_000,
  startupWaitMs: 180_000,
  startedIdleMs: 30_000,
}

export interface SmokeSession {
  job: string
  attempt: string
  batch: string
}

export interface SmokeWorldOptions {
  sessions: number
  sessionLimit: number
  timing?: Partial<TurnTiming>
  /** The runner's VM capacity; the bridge's report unless given. */
  turnCapacity?: () => number
  /** The opening text of each session's first turn, by attempt. */
  text?: (attempt: string) => string | undefined
  /** In-turn messages, by attempt; none unless given. */
  nextDelivery?: (attempt: string) => Promise<{ text: string; seq: bigint } | undefined>
}

/** The route of the smoke sessions' lane offers: Claude subscription, tool worker. */
export const SMOKE_ROUTE = 'claude tools'

async function freePort() {
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address() as { port: number }
  probe.close()
  await once(probe, 'close')
  return port
}

/**
 * Stands between the relays and the bridge on `INTAKE_VM_PORT`, passing bytes on unchanged, and
 * reads each connection's lane offer (the `bench-lane/1 <route>` line `relay.mjs` writes first)
 * and the bridge's start reply (`LANE_START` in `lane-offers.ts`), so a test sees a route's open
 * offers: offered, not started and not closed.
 */
async function laneWitness(listenPort: number, bridgePort: number) {
  const open = new Map<Socket, string>()
  const sockets = new Set<Socket>()
  const server: Server = createServer((relay) => {
    const bridge = connect(bridgePort, '127.0.0.1')
    sockets.add(relay)
    sockets.add(bridge)
    let fromRelay = Buffer.alloc(0)
    let fromBridge = Buffer.alloc(0)
    let offered = false
    let started = false

    const end = () => {
      open.delete(relay)
      relay.destroy()
      bridge.destroy()
      sockets.delete(relay)
      sockets.delete(bridge)
    }

    relay.on('data', (bytes: Buffer) => {
      if (offered || fromRelay.length > 64) {
        return
      }
      fromRelay = Buffer.concat([fromRelay, bytes])
      const lineEnd = fromRelay.indexOf(0x0a)
      if (lineEnd >= 0) {
        offered = true
        if (!started) {
          open.set(relay, fromRelay.subarray(0, lineEnd).toString('latin1'))
        }
      }
    })
    bridge.on('data', (bytes: Buffer) => {
      if (started || fromBridge.length > 16) {
        return
      }
      fromBridge = Buffer.concat([fromBridge, bytes])
      if (fromBridge.indexOf(0x0a) >= 0) {
        started = true
        open.delete(relay)
      }
    })
    relay.pipe(bridge)
    bridge.pipe(relay)
    relay.on('error', end)
    bridge.on('error', end)
    relay.on('close', end)
    bridge.on('close', end)
  })
  server.listen(listenPort, '127.0.0.1')
  await once(server, 'listening')

  const openOffers = (route: string) =>
    [...open.values()].filter((line) => line === `bench-lane/1 ${route}`).length

  const close = async () => {
    for (const socket of sockets) {
      socket.destroy()
    }
    server.close()
  }

  return { openOffers, close }
}

/**
 * A processing fixture, the real tool server and the bridge to the paired relays, with
 * `sessions` queued lot sessions on the Claude subscription tool route (`shared-vm-agent/3`).
 * Records when each turn's driver is entered and counts each call of its real `recordChild`, and
 * sees the route's open lane offers through a pass-through in front of the bridge.
 */
export async function smokeWorld(t: TestContext, options: SmokeWorldOptions) {
  const own = ownedResources(t)
  const root = await mkdtemp(join(tmpdir(), 'vm-smoke-'))
  own(() => rm(root, { recursive: true, force: true }))
  const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
  own(() => fixture.dispose())
  const selection = { provider: 'claude', authentication: 'subscription', model: 'haiku' } as const
  await saveAgentSettings(
    fixture.api.pool,
    fixture.config,
    singleProvider({
      selection,
      expected_revision: '0',
      session_concurrency: options.sessionLimit,
    }),
  )
  const server = await startSessionToolServer({
    pool: fixture.runner.pool,
    config: fixture.config,
    statusIntervalMs: 0,
  })
  own(() => server.close())
  const bridgePort = await freePort()
  const bridge = await startSessionBridge(
    process.env.INTAKE_VM_PAIR!,
    bridgePort,
    // The smoke turns reach no deployment, so nothing needs protecting.
    { protectedHosts: [], confirmEvidence: server.confirmEvidence },
    undefined,
    undefined,
    { ...DEFAULT_TURN_TIMING, ...options.timing },
  )
  own(async () => bridge.close())
  const lanes = await laneWitness(Number(process.env.INTAKE_VM_PORT), bridgePort)
  own(() => lanes.close())
  const sessions: SmokeSession[] = []
  const profile = { id: 'shared-vm-agent/3', agent: selection, settingsRevision: '1' } as const
  while (sessions.length < options.sessions) {
    const capture = await fixture.seedCapture()
    for (const lot of [capture.packetA, capture.packetB].slice(
      0,
      options.sessions - sessions.length,
    )) {
      const { job, attempt } = await lotSession(fixture, capture, lot, { state: 'queued', profile })
      sessions.push({ job, attempt, batch: capture.batch.id })
    }
  }
  /** When each attempt's turn entered the driver, on the monotonic clock (`performance.now()`). */
  const entered = new Map<string, number>()
  /** Calls of the real `recordChild` by attempt, counted before each runs. */
  const recordCalls = new Map<string, number>()
  const driver: SessionDriver = (turn, context) => {
    const attempt = context.identity.attemptId
    entered.set(attempt, performance.now())
    const recordChild = context.recordChild
    return bridge.driver(
      {
        ...turn,
        text: options.text?.(attempt) ?? turn.text,
        nextDelivery: options.nextDelivery
          ? () => options.nextDelivery!(attempt)
          : turn.nextDelivery,
      },
      {
        ...context,
        // Counted at the call, so a command recorded and then cleared with the slot still counts.
        recordChild:
          recordChild &&
          (async (child) => {
            recordCalls.set(attempt, (recordCalls.get(attempt) ?? 0) + 1)
            return recordChild(child)
          }),
      },
    )
  }
  /** How many times the attempt's turns called `recordChild`: each a command recorded. */
  const commandsRecorded = (session: SmokeSession) => recordCalls.get(session.attempt) ?? 0
  const deps: SessionRunnerDeps = {
    pool: fixture.runner.pool,
    config: fixture.config,
    host: { stateRoot: root, env: {}, claudeExecutable: '/unused', codexExecutable: '/unused' },
    toolUrl: server.url,
    drivers: { 'shared-vm-agent/3': driver },
    turnCapacity: options.turnCapacity ?? bridge.turnCapacity,
  }
  const stop = new AbortController()
  const running = new Set<Promise<unknown>>()
  own(async () => {
    stop.abort()
    await Promise.allSettled(running)
  })
  /** Invokes the runner for a session once, as the supervisor would. */
  const run = (session: SmokeSession) => {
    const result = runSessionTurn(deps, session.attempt, stop.signal)
    running.add(result)
    result.catch(() => undefined)
    return result
  }
  /** Cancels the session's attempt through the Processing route, as the operator does. */
  const cancel = async (session: SmokeSession) => {
    const job = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [session.job],
    )
    const response = await fixture.http(
      `/batches/${session.batch}/processing/${session.job}/cancellation`,
      { expected_revision: job.rows[0].revision, attempt_id: session.attempt },
    )
    assert.equal(response.status, 200, JSON.stringify(response.value))
  }
  return {
    fixture,
    pool: fixture.db.pool,
    bridge,
    sessions,
    entered,
    commandsRecorded,
    openOffers: () => lanes.openOffers(SMOKE_ROUTE),
    run,
    cancel,
    own,
  }
}
