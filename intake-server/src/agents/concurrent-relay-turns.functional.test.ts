import { fastClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { assert, test, describe } from 'vitest'
import type { TestHooks } from '@invimport/test-kit'
import { spawn, spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { freePort } from '@invimport/test-kit/io'
import { killedGroup, ownedResources, ownedTask, type Own } from '@invimport/test-kit/owned'
import { processingFixture } from '#test/support/processing.ts'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { formedLotSessions } from '#test/support/lot-sessions.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'

useSystemClock()

describe('concurrent-relay-turns', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  const relay = resolve(import.meta.dirname, '../../../tooling/deployment/bridge/relay.mjs')
  const fakeGuest = resolve(import.meta.dirname, '../../tests/support/fake-vm-guest.ts')

  // Stands in for Lima: a launch through the turn keeper runs the fake paired guest, a stop succeeds and
  // the status and catalogue pumps fail, which the relay retries apart from its turns.
  const FAKE_LIMACTL = `#!/bin/sh
shift 3
[ "$1" = sudo ] && shift
case "$1" in
  bench-turn) case "$2" in launch) exec node --import tsx "$FAKE_GUEST" "$@" ;; stop) exit 0 ;; esac; exit 2 ;;
  docker) exit 1 ;;
esac
exit 2
`

  /** The coordinator timing records the start-gate case reads. */
  const TIMING_EVENTS = new Set(['vm_turn_acquiring', 'vm_guest_go', 'vm_turn_admitted'])

  /**
   * Monotonic speedup (`scaleWall: false`). At most 3, so each 45 s budget that a guest exchange
   * must beat (connection wait, removal proof) still leaves 15 s of real time.
   */
  const FAST_CLOCK_SPEED = 3

  /** How each fake guest behaves, and the relay's capacity. */
  interface GuestOptions {
    holdMs?: number
    /** Holds each guest after admission until the test releases the barrier. */
    holdUntilRelease?: boolean
    /** Holds each guest before admission until the test releases the barrier. */
    admitUntilRelease?: boolean
    turns?: number
    /** The VM memory the guest reports; 8 GiB unless set. */
    memoryMib?: number
    /** How long the guest's provider takes to be admitted. */
    admitMs?: number
  }

  /** How long cleanup waits for the relay to exit. */
  const STOP_MS = 30_000

  /** A real Claude relay whose whole process group is killed and reaped afterwards. */
  function startRelay(
    own: Own,
    root: string,
    port: number,
    guest: GuestOptions,
    barriers: { holdReleasePath: string; admitReleasePath: string },
  ) {
    const child = spawn(
      process.execPath,
      [relay, 'bench-agent-test', String(port), '/guest', 'runner:test'],
      {
        detached: true,
        stdio: 'ignore',
        env: {
          PATH: join(root, 'bin') + ':' + process.env.PATH,
          INTAKE_VM_CLAUDE_SUBSCRIPTION: '1',
          ...(guest.turns ? { INTAKE_VM_RELAY_TURNS: String(guest.turns) } : {}),
          FAKE_GUEST: fakeGuest,
          FAKE_GUEST_PAIR: join(root, 'bench-guest'),
          FAKE_GUEST_LOG: root,
          FAKE_GUEST_HOLD_MS: String(guest.holdMs ?? 0),
          FAKE_GUEST_MEMORY_MIB: String(guest.memoryMib ?? 8192),
          FAKE_GUEST_ADMIT_MS: String(guest.admitMs ?? 0),
          ...(guest.holdUntilRelease ? { FAKE_GUEST_HOLD_RELEASE: barriers.holdReleasePath } : {}),
          ...(guest.admitUntilRelease
            ? { FAKE_GUEST_ADMIT_RELEASE: barriers.admitReleasePath }
            : {}),
        },
      },
    )
    own(killedGroup(child, STOP_MS))
  }

  /**
   * Two queued Claude tool sessions, two lots' Research of one batch, a coordinator and a relay
   * whose guests behave as `guest` says.
   */
  async function twoSessions(t: TestHooks, guest: GuestOptions) {
    // Before the batch, so the relay and the turns are released before its fixture.
    const own = ownedResources(t)
    // Short: the pairing directory sits in it.
    const root = await mkdtemp('/tmp/relay-turns-')
    own(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    await mkdir(join(root, 'bin'))
    await writeFile(join(root, 'bin', 'limactl'), FAKE_LIMACTL)
    await chmod(join(root, 'bin', 'limactl'), 0o755)
    const lots = await formedLotSessions(t, {
      count: 2,
      selection: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
      sessionConcurrency: 2,
    })
    const fixture: Fixture = lots.fixture
    const sessions = lots.sessions.map((session) => session.attempt)
    const lotSessions = lots.sessions
    const port = await freePort()
    const turnTiming = {
      peerWaitMs: 45_000,
      startupHoldMs: 120_000,
      startupWaitMs: 180_000,
      startedIdleMs: 500,
      journalProbeMs: 500,
      startedTeardownMs: 500,
    }
    const bridge = await startSessionBridge(
      join(root, 'bench-coordinator'),
      port,
      { protectedHosts: [] },
      undefined,
      undefined,
      turnTiming,
    )
    own(async () => {
      bridge.close()
    })
    const holdReleasePath = join(root, 'release-hold')
    const admitReleasePath = join(root, 'release-admit')
    startRelay(own, root, port, guest, { holdReleasePath, admitReleasePath })
    const releaseHold = () => writeFile(holdReleasePath, '1')
    const releaseAdmit = () => writeFile(admitReleasePath, '1')
    // Turns that have reached the coordinator's driver, counted before its startup gate.
    const entered = { count: 0 }
    const driver: typeof bridge.driver = (turn, context) => {
      entered.count += 1
      return bridge.driver(turn, context)
    }
    // Each turn is owned from its start, so a failing test stops and joins it before the relay,
    // the bridge and the fixture whose pool it uses are released.
    const run = (attemptId: string) =>
      ownedTask(own, (signal) =>
        runSessionTurn(
          {
            pool: fixture.runner.pool,
            config: fixture.config,
            host: {
              stateRoot: root,
              env: {},
              claudeExecutable: '/unused',
              codexExecutable: '/unused',
            },
            toolUrl: 'http://127.0.0.1:1',
            drivers: { 'shared-vm-agent/4': driver },
            turnCapacity: bridge.turnCapacity,
          },
          attemptId,
          signal,
        ),
      )

    return {
      root,
      fixture,
      sessions,
      lotSessions,
      run,
      port,
      releaseHold,
      releaseAdmit,
      entered,
      turnTiming,
    }
  }

  async function sessionRow(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{ session_state: string; turn_count: string }>(
      'SELECT session_state,turn_count::text FROM agent_session WHERE attempt_id=$1',
      [attemptId],
    )
    return rows.rows[0]
  }

  async function failureCodes(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{ code: string }>(
      "SELECT diagnostic->>'code' AS code FROM agent_session_failure WHERE attempt_id=$1",
      [attemptId],
    )
    return rows.rows.map((row) => row.code)
  }

  async function heldSlots(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{ attempt_id: string; turn_child: string | null }>(
      'SELECT attempt_id,turn_child FROM agent_slot WHERE attempt_id IS NOT NULL',
    )
    return rows.rows
  }

  type TurnEvent = 'start' | 'admitted' | 'end'

  async function logLines(root: string) {
    const text = await readFile(join(root, 'turns.log'), 'utf8').catch(() => '')
    return text
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(' '))
  }

  /** Each logged turn's start, admission and end times, by attempt. */
  async function turnLog(root: string) {
    const turns = new Map<string, Partial<Record<TurnEvent, number>>>()
    for (const [event, attemptId, at] of await logLines(root)) {
      if (event === 'launch' || event === 'lineage') {
        continue
      }
      const turn = turns.get(attemptId) ?? {}
      turn[event as TurnEvent] = Number(at)
      turns.set(attemptId, turn)
    }
    return turns
  }

  /** The lineage each turn's command named, by attempt: the guest's session directory. */
  async function commandLineages(root: string) {
    const lineages = new Map<string, string>()
    for (const [event, attemptId, lineage] of await logLines(root)) {
      if (event === 'lineage') {
        lineages.set(attemptId, lineage)
      }
    }
    return lineages
  }

  /** Resolves once a process other than this one has a connection open to the coordinator. */
  async function relayConnected(port: number) {
    const deadline = Date.now() + 15_000
    for (;;) {
      const peers = spawnSync(
        'lsof',
        ['-nP', `-iTCP@127.0.0.1:${port}`, '-sTCP:ESTABLISHED', '-t'],
        {
          encoding: 'utf8',
        },
      )
      const pids = peers.stdout.split('\n').filter((pid) => pid && pid !== String(process.pid))
      if (pids.length) {
        return
      }
      assert.ok(Date.now() < deadline, 'the relay never connected')
      await new Promise((settle) => setTimeout(settle, 100))
    }
  }

  /** When each fake guest the relay started began, in order. */
  async function launchTimes(root: string) {
    return (await logLines(root))
      .filter(([event]) => event === 'launch')
      .map(([, , at]) => Number(at))
      .sort((a, b) => a - b)
  }

  /** How many fake guests the relay has started. */
  async function launches(root: string) {
    return (await launchTimes(root)).length
  }

  /** Resolves once the fake guest has logged the attempt's turn as started. */
  async function started(root: string, attemptId: string) {
    const deadline = Date.now() + 60_000
    while (!(await turnLog(root)).get(attemptId)?.start) {
      assert.ok(Date.now() < deadline, `turn ${attemptId} never started`)
      await new Promise((settle) => setTimeout(settle, 50))
    }
  }

  /** Resolves once at least `count` turns have logged `start`. */
  async function startedCount(root: string, count: number) {
    const deadline = Date.now() + 60_000
    for (;;) {
      const turns = await turnLog(root)
      const begun = [...turns.values()].filter((turn) => turn.start !== undefined).length
      if (begun >= count) {
        return
      }
      assert.ok(Date.now() < deadline, `fewer than ${count} turns started`)
      await new Promise((settle) => setTimeout(settle, 50))
    }
  }

  test(
    'two tool turns for one provider run at once through one relay',
    { timeout: 150_000 },
    async (t) => {
      const { root, fixture, sessions, lotSessions, run, releaseHold } = await twoSessions(t, {
        holdUntilRelease: true,
      })
      const [first, second] = sessions
      const firstTurn = run(first)
      // The second starts once the first's guest has its command, so its connection is taken.
      await started(root, first)
      const secondTurn = run(second)
      // Both guests hold their turns at once: the second has started and the first has not ended.
      await started(root, second)
      const holding = await turnLog(root)
      assert.strictEqual(holding.get(first)?.end, undefined, JSON.stringify([...holding]))
      await releaseHold()
      const results = await Promise.all([firstTurn, secondTurn])
      const codes = await failureCodes(fixture, second)
      assert.deepEqual(results, ['finished', 'finished'], JSON.stringify(codes))
      for (const attemptId of sessions) {
        assert.deepEqual(await failureCodes(fixture, attemptId), [])
      }
      assert.deepEqual(await heldSlots(fixture), [])
      // The VM tests key a session's files by `LotSession.lineage`: the guest must run there.
      // It differs from the job, so keying by the job would fail here.
      for (const session of lotSessions) {
        assert.notStrictEqual(session.lineage, session.job)
      }
      assert.deepEqual(
        await commandLineages(root),
        new Map(lotSessions.map((session) => [session.attempt, session.lineage])),
      )
    },
  )

  test(
    'a turn that finds every connection busy goes back to the queue and runs later',
    { timeout: 240_000 },
    async (t) => {
      useClock(t, fastClock(FAST_CLOCK_SPEED, undefined, { scaleWall: false }))
      const { root, fixture, sessions, run, releaseHold, turnTiming } = await twoSessions(t, {
        holdUntilRelease: true,
        turns: 1,
      })
      const [first, second] = sessions
      const firstTurn = run(first)
      await started(root, first)
      // The relay carries one turn, so the second's wait ends with no free connection.
      // Shorten peerWaitMs only for the turn expected to time out; the first and final turns keep 45 s.
      turnTiming.peerWaitMs = 3_000
      try {
        assert.strictEqual(await run(second), 'queued')
      } finally {
        turnTiming.peerWaitMs = 45_000
      }
      assert.deepEqual(await sessionRow(fixture, second), {
        session_state: 'queued',
        turn_count: '0',
      })
      assert.deepEqual(await failureCodes(fixture, second), [])
      const held = await heldSlots(fixture)
      assert.ok(!held.some((slot) => slot.attempt_id === second), JSON.stringify(held))
      await releaseHold()
      assert.strictEqual(await firstTurn, 'finished')
      // Once the first has ended, the requeued session runs.
      assert.strictEqual(await run(second), 'finished')
      assert.deepEqual(await sessionRow(fixture, second), {
        session_state: 'finished',
        turn_count: '1',
      })
    },
  )

  test('an idle relay starts no guest', { timeout: 60_000 }, async (t) => {
    const { root, sessions, run, port } = await twoSessions(t, { holdMs: 0 })
    // The relay's lane is connected to the coordinator...
    await relayConnected(port)
    // ...and after a pause, it has started no guest.
    await new Promise((settle) => setTimeout(settle, 1_500))
    assert.strictEqual(await launches(root), 0)
    // The relay was connected all along: a turn gets a guest started for it.
    assert.strictEqual(await run(sessions[0]), 'finished')
    assert.strictEqual(await launches(root), 1)
  })

  test(
    'a turn past what the VM can hold stays queued, and runs once the first has ended',
    { timeout: 180_000 },
    async (t) => {
      useClock(t, fastClock(FAST_CLOCK_SPEED, undefined, { scaleWall: false }))
      // 2 GiB holds one tool turn; the session limit allows two. The first is held while the second is tried.
      const { root, fixture, sessions, run, releaseHold } = await twoSessions(t, {
        holdUntilRelease: true,
        memoryMib: 2048,
      })
      const [first, second] = sessions
      const firstTurn = run(first)
      await started(root, first)
      assert.strictEqual(await run(second), 'queued')
      assert.deepEqual(await sessionRow(fixture, second), {
        session_state: 'queued',
        turn_count: '0',
      })
      assert.deepEqual(await failureCodes(fixture, second), [])
      assert.strictEqual((await turnLog(root)).get(second), undefined)
      await releaseHold()
      assert.strictEqual(await firstTurn, 'finished')
      assert.strictEqual(await run(second), 'finished')
    },
  )

  test(
    'turns started together start one at a time, then run at once',
    { timeout: 120_000 },
    async (t) => {
      // The coordinator's own records, in the order it wrote them. A turn records `vm_turn_acquiring`
      // as it passes the startup gate, so the gate is observed without waiting on relay offers.
      const logs = captureLogs(t, { keep: (record) => TIMING_EVENTS.has(String(record.event)) })
      const timing = (event: string) => logs.records.filter((record) => record.event === event)
      const { root, sessions, run, releaseHold, releaseAdmit, entered } = await twoSessions(t, {
        holdUntilRelease: true,
        admitUntilRelease: true,
      })
      // Until a guest reports the VM's memory it holds one turn, so the second session stays queued,
      // and is tried again as each of the worker's passes does (`sessionStarts`).
      const runWhenHeld = async (attemptId: string) => {
        const deadline = Date.now() + 60_000
        for (;;) {
          const state = await run(attemptId)
          if (state !== 'queued' || Date.now() > deadline) {
            return state
          }
          await new Promise((settle) => setTimeout(settle, 100))
        }
      }
      const pending = Promise.all(sessions.map(runWhenHeld))
      // Both turns have reached the driver, and the first's guest waits on admission.
      const reached = Date.now() + 60_000
      while (entered.count < 2) {
        assert.ok(Date.now() < reached, 'both turns never reached the driver')
        await new Promise((settle) => setTimeout(settle, 50))
      }
      await startedCount(root, 1)
      // Both turns are in the driver and the first is held before admission: only it passed the gate.
      await new Promise((settle) => setTimeout(settle, 500))
      assert.strictEqual(timing('vm_turn_acquiring').length, 1, JSON.stringify(logs.records))
      assert.strictEqual(timing('vm_guest_go').length, 1, JSON.stringify(logs.records))
      await releaseAdmit()
      // Both turns start while the first is still holding.
      await startedCount(root, 2)
      const holding = await turnLog(root)
      assert.ok(
        [...holding.values()].every((turn) => turn.end === undefined),
        JSON.stringify([...holding]),
      )
      await releaseHold()
      const results = await pending
      assert.deepEqual(results, ['finished', 'finished'])
      const turns = await turnLog(root)
      const [a, b] = sessions
        .map((attemptId) => turns.get(attemptId)!)
        .sort((x, y) => x.start! - y.start!)
      // The second's guest was started only once the first's provider was admitted...
      const launched = await launchTimes(root)
      assert.strictEqual(launched.length, 2)
      assert.ok(launched[1] >= a.admitted!, JSON.stringify({ a, b, launched }))
      assert.ok(b.start! >= a.admitted!, JSON.stringify({ a, b }))
      // ...as the coordinator saw it: the second turn passed the gate after the first was admitted.
      const order = logs.records.map((record) => String(record.event))
      assert.strictEqual(timing('vm_turn_acquiring').length, 2, JSON.stringify(order))
      const firstAdmitted = order.indexOf('vm_turn_admitted')
      assert.ok(firstAdmitted >= 0, JSON.stringify(order))
      assert.ok(firstAdmitted < order.lastIndexOf('vm_turn_acquiring'), JSON.stringify(order))
      assert.ok(firstAdmitted < order.lastIndexOf('vm_guest_go'), JSON.stringify(order))
    },
  )
})
