// Relay lanes and the turn keeper behind them, in the test process, in front of the real bridge.
// Each lane behaves as the real ones do, and cites the code it follows:
// - it offers `bench-lane/2 <provider> <method> <kind>` and sends nothing more until the
//   coordinator's start line (`relay.mjs`, `LANE_OFFER` and `awaitStart`);
// - it reads the start line whole, across reads, and takes only `go default`, `go probe` or
//   `go <version_id>` (`relay.mjs`, `awaitStart` and `START_LINE`);
// - the keeper resolves the selector once, when it journals the run: `default` to the route's
//   default, a named version only while it exists and isn't retired, `probe` to nothing, and the
//   `none` route to nothing; a version it can't mount is `credential_missing`
//   (`keeper.mjs`, `resolveSelector`);
// - each launch gets a new `run_id` (`relay.mjs`, `carryTurn`), which the keeper passes, with
//   the selector and the version it mounted, to the guest (`container-specs.mjs`,
//   `laneEnvironment`), and the guest greets with them (`guest-main.ts`);
// - TLS then runs over the same connection, as the relay pipes the guest's stdio onto it;
// - once the guest's connection has ended, the keeper removes the run and writes
//   `runs/<run_id>.removed` (`keeper.mjs`, `finishRemoval`; `journal.mjs`, `settle`), unless the
//   test holds the removal back.
import type { TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { connect as netConnect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, type TLSSocket } from 'node:tls'
import { pairedCertificates } from './vm-pairing.ts'
import { freePort } from './manual-process.ts'
import { emptyProcessingMedia, manualInputFixture } from './processing-input.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { startSessionBridge, type TurnTiming } from '#/agents/shared-vm/coordinator.ts'
import { serveGuestTurn, type GuestTurnOptions } from '#/agents/shared-vm/guest-turn.ts'
import type { nativeTurn } from '#/agents/shared-vm/native-turn.ts'
import { sessionInputV6, sessionLotInputManifest } from '#/processing/session-input.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'
import type { TurnChild } from '#/agents/session/slots.ts'

export type LaneProvider = 'claude' | 'codex'
export type LaneRoute = LaneProvider | 'none'
export type LaneKind = 'tools' | 'plain'

/** What the keeper resolved for one launch, as the guest greets with it. */
export interface LaneBinding {
  selector: string
  route: LaneRoute
  version_id: string | null
  run_id: string
  credential_missing: boolean
}

export interface StartedLane {
  /** The start line's selector, as the relay read it. */
  selector: string
  binding: LaneBinding
  /** The guest's TLS connection, over the lane's own connection. */
  socket: TLSSocket
  kind: LaneKind
  /** The lane's connection: the relay's end of it. */
  lane: Socket
}

const VERSION_ID = /^[0-9a-f]{32}$/
const START_LINE = /^go (default|probe|[0-9a-f]{32})$/
/** As `relay.mjs` bounds the start line it reads. */
const MAX_START_LINE = 64

export const TIMING: TurnTiming = {
  toolWorkerPeerWaitMs: 1500,
  peerWaitMs: 1500,
  startupHoldMs: 5000,
  startupWaitMs: 5000,
  startedIdleMs: 1000,
}

/** The guest store and the keeper's journal and removal records. */
export class FakeKeeper {
  readonly defaults: Record<LaneProvider, string | null> = { claude: null, codex: null }
  readonly versions = new Set<string>()
  readonly retired = new Set<string>()
  /** Every run the keeper journaled, by `run_id`, with what it mounted. */
  readonly runs = new Map<string, LaneBinding>()
  /** While set, runs keep their containers when their connection ends: no record is written. */
  holdRemovals = false

  constructor(readonly recordsDir: string) {}

  /** Resolves a start line's selector once, as the keeper does when it journals the run. */
  resolve(route: LaneRoute, selector: string): LaneBinding {
    const runId = randomUUID()
    let version: string | null = null
    let missing = false
    if (selector !== 'probe' && route !== 'none') {
      const wanted = selector === 'default' ? this.defaults[route] : selector
      const usable = wanted !== null && this.versions.has(wanted) && !this.retired.has(wanted)
      version = usable ? wanted : null
      missing = !usable
    }
    const binding = {
      selector,
      route,
      version_id: version,
      run_id: runId,
      credential_missing: missing,
    }
    this.runs.set(runId, binding)
    return binding
  }

  /** Writes the run's removal record, as the keeper does once its containers are gone. */
  async remove(runId: string) {
    await writeFile(join(this.recordsDir, runId + '.removed'), new Date().toISOString(), {
      mode: 0o644,
    })
  }
}

/** A sealed session input the guest accepts for the route: `/3` for tools, `/1` otherwise. */
export function laneManifest(provider: LaneProvider, kind: LaneKind) {
  const capture = manualInputFixture()
  const lot = capture.lots[0].id
  const media = emptyProcessingMedia(capture, lot)
  const profile = kind === 'tools' ? 'shared-vm-agent/3' : 'shared-vm-agent/1'
  return sessionInputV6(
    sessionLotInputManifest(
      capture,
      lot,
      'research',
      { manifest: media.bytes.toString('utf8'), sha256: media.digest.toString('hex') },
      {
        id: profile,
        agent: {
          provider,
          authentication: 'subscription',
          model: provider === 'codex' ? 'gpt-test-one' : 'claude-opus-5-5',
        },
        settingsRevision: '1',
      },
    ),
  ) as unknown as SessionDriverContext['manifest']
}

export const laneTurn = {
  instructions: 'Rules',
  text: 'Opening',
  tools: [],
  toolUrl: 'http://127.0.0.1:1',
  capability: 'c',
  onStarted: async () => {},
} as unknown as SessionTurn

/** A driver context whose `recordChild` keeps each record, and runs `onRecord` inside it. */
export function laneContext(
  manifest: SessionDriverContext['manifest'],
  options: {
    signal?: AbortSignal
    credentialVersion?: string
    onRecord?: (child: TurnChild) => void | Promise<void>
  } = {},
) {
  const children: TurnChild[] = []
  const value = {
    identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
    manifest,
    cwd: '/unused',
    signal: options.signal ?? AbortSignal.timeout(20_000),
    recordChild: async (child: TurnChild) => {
      children.push(child)
      await options.onRecord?.(child)
    },
    ...(options.credentialVersion ? { credentialVersion: options.credentialVersion } : {}),
  } as SessionDriverContext
  return { value, children }
}

export interface LaneWorldOptions {
  /** Runs after a start line is read and before the keeper resolves it. */
  beforeResolve?: (route: LaneRoute, selector: string) => Promise<void>
  /** Runs after the keeper resolved the selector and before the guest connects. */
  beforeGreet?: (binding: LaneBinding) => Promise<void>
  /** Takes each started lane instead of `started()`; the relay then offers another of its route. */
  serve?: (lane: StartedLane) => void
}

/**
 * The bridge, a fake keeper and the lanes the test offers. Lanes start in the order the
 * coordinator writes their start lines; `started()` gives them in that order.
 */
export async function laneWorld(t: TestContext, options: LaneWorldOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'vm-lanes-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await pairedCertificates(root)
  const sessionsRoot = join(root, 'sessions')
  const recordsDir = join(root, 'runs')
  await mkdir(sessionsRoot)
  await mkdir(recordsDir)
  const keeper = new FakeKeeper(recordsDir)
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
  const startedLanes: StartedLane[] = []
  const waiting: ((lane: StartedLane) => void)[] = []
  const sockets = new Set<Socket>()
  // The run each started lane launched.
  const laneRuns = new WeakMap<Socket, string>()
  t.after(() => {
    for (const socket of sockets) {
      socket.destroy()
    }
  })

  const onStarted = (started: StartedLane) => {
    if (options.serve) {
      options.serve(started)
      return
    }
    const next = waiting.shift()
    if (next) {
      next(started)
    } else {
      startedLanes.push(started)
    }
  }

  /** The next lane the coordinator starts, in start order. */
  const started = (ms = 5000) => {
    const ready = startedLanes.shift()
    if (ready) {
      return Promise.resolve(ready)
    }
    return new Promise<StartedLane>((settle, fail) => {
      const timer = setTimeout(() => fail(new Error('no_lane_started')), ms)
      waiting.push((lane) => {
        clearTimeout(timer)
        settle(lane)
      })
    })
  }

  /**
   * One lane of `route`, offered with `offerLine` (the current one unless given). Resolves once
   * the offer is written; the lane starts when the coordinator asks.
   */
  const offer = async (route: LaneRoute, kind: LaneKind, offerLine?: string) => {
    const lane = netConnect(port, '127.0.0.1')
    sockets.add(lane)
    lane.on('error', () => lane.destroy())
    await once(lane, 'connect')
    const method = route === 'none' ? 'none' : 'subscription'
    lane.write(offerLine ?? `bench-lane/2 ${route} ${method} ${kind}\n`)
    let received = Buffer.alloc(0)
    const read = (bytes: Buffer) => {
      received = Buffer.concat([received, bytes])
      const end = received.indexOf(0x0a)
      if (end < 0) {
        if (received.length > MAX_START_LINE) {
          lane.destroy()
        }
        return
      }
      lane.off('data', read)
      const match = START_LINE.exec(received.subarray(0, end).toString('latin1'))
      if (!match || received.length > end + 1) {
        lane.destroy()
        return
      }
      lane.pause()
      void startGuest(lane, route, kind, match[1])
    }
    lane.on('data', read)
    lane.once('close', () => {
      // A launch's removal follows its connection's end, unless the test holds it.
      const runId = laneRuns.get(lane)
      if (runId && !keeper.holdRemovals) {
        void keeper.remove(runId)
      }
    })
    return lane
  }

  const startGuest = async (lane: Socket, route: LaneRoute, kind: LaneKind, selector: string) => {
    // The relay offers its next lane once one starts (`relay.mjs`, `fillLanes`).
    if (options.serve) {
      void offer(route, kind)
    }
    await options.beforeResolve?.(route, selector)
    const binding = keeper.resolve(route, selector)
    laneRuns.set(lane, binding.run_id)
    await options.beforeGreet?.(binding)
    if (lane.destroyed) {
      // Its connection ended while the keeper was starting it: the run is removed all the same.
      if (!keeper.holdRemovals) {
        void keeper.remove(binding.run_id)
      }
      return
    }
    const socket = connect({
      ...(await pairing(join(root, 'bench-guest'))),
      socket: lane,
      servername: 'bench-coordinator',
    })
    socket.on('error', () => socket.destroy())
    try {
      await once(socket, 'secureConnect')
    } catch {
      return
    }
    onStarted({ selector, binding, socket, kind, lane })
  }

  return { root, port, bridge, keeper, sessionsRoot, recordsDir, offer, started }
}

/** The flags the real guest greets with for its kind (`guest-turn.ts`, `serveGuestTurn`). */
export function laneGreeting(started: StartedLane, extra: Record<string, unknown> = {}) {
  const tools = started.kind === 'tools'
  return {
    ready: protocol,
    reapProof: tools,
    terminalProbe: true,
    builtinTools: tools,
    evidenceFiles: tools,
    ...(tools ? { evidenceRelease: 1 } : {}),
    turnPolicy: tools,
    claudeSubscription: started.binding.route === 'claude',
    codexSubscription: started.binding.route === 'codex',
    lane: started.binding,
    ...extra,
  }
}

/** The test as the guest: greets as `laneGreeting` does, then reads and writes raw frames. */
export async function rawGuest(started: StartedLane, extra: Record<string, unknown> = {}) {
  const frames = new Frames(started.socket)
  await frames.send(laneGreeting(started, extra))
  return frames
}

/** The real guest turn handler on a started lane, with the keeper's records for a probe. */
export function realGuest(
  world: { sessionsRoot: string; recordsDir: string; root: string },
  started: StartedLane,
  runNative?: typeof nativeTurn,
) {
  const tools = started.kind === 'tools'
  const route = started.binding.route
  return serveGuestTurn(started.socket, {
    provider: route === 'none' ? undefined : route,
    isolated: tools,
    reapProof: tools,
    sessionsRoot: world.sessionsRoot,
    reapPath: join(world.root, 'reap-' + started.binding.run_id),
    policyPath: join(world.root, 'policy-' + started.binding.run_id + '.json'),
    lane: started.binding,
    ...(started.selector === 'probe' ? { removalRecords: world.recordsDir } : {}),
    ...(runNative ? { runNative } : {}),
  } as GuestTurnOptions)
}

export function isVersion(value: string) {
  return VERSION_ID.test(value)
}
