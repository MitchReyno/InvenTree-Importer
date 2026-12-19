import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { DEFAULT_TURN_TIMING, smokeWorld, type SmokeSession } from '../support/vm-smoke-world.ts'
import {
  assertionPassed,
  before,
  configureFakeCli,
  controlRequests,
  createdSince,
  deadline,
  failureCodes,
  guestNames,
  progress,
  sessionFileExists,
  sessionLimit,
  sessionState,
  smokeControl,
  smokeMode,
  vmNow,
  within,
  writeSessionFile,
} from '../support/vm-smoke.ts'
import { describe } from 'node:test'

useSystemClock()

describe('shared-vm-admission', () => {
  /**
   * `smoke.sh` mode `admission` on the `controlled-provider` runner. The fake CLI runs in its
   * `guest-tools` mode, so its `system/init` reports the built-ins the sealed manifest passes, and
   * delays its `initialize` reply past the 45 s admission bound (`claude-session-admission.ts`).
   */
  const SLOW = { subtype: 'initialize', ms: 60_000 } as const
  /** `MAX_STARTUP_RETRIES` in `session-runner.ts`. */
  const MAX_STARTUP_RETRIES = 2
  const skip = smokeMode !== 'admission'
  /** How long the second turn is watched for a guest while the first is held at each point. */
  const WINDOW_MS = 15_000
  /** One attempt: the 45 s admission bound, the guest's start and its removal. */
  const ATTEMPT_MS = 150_000

  /** Create events of one launch's containers since `since` (VM seconds). */
  async function createdOf(runId: string, since: number, ms?: number) {
    const names = guestNames(runId)
    return (await createdSince(since, ms)).filter((each) => names.includes(each.name))
  }

  /** Invokes the runner for the session once, bounded from just before the call. */
  function attempt(world: Awaited<ReturnType<typeof smokeWorld>>, session: SmokeSession) {
    const by = deadline(ATTEMPT_MS)
    return before(world.run(session), by, 'the attempt')
  }

  test(
    'a CLI always too slow to admit is requeued for each counted retry, then fails for admission',
    { skip: skip || smokeControl, timeout: 900_000 },
    async (t) => {
      const world = await smokeWorld(t, { sessions: 1, sessionLimit: sessionLimit() })
      const [session] = world.sessions
      await configureFakeCli(session.lineage, { admission: SLOW })
      for (let retry = 1; retry <= MAX_STARTUP_RETRIES; retry++) {
        progress(`always slow: attempt ${retry}`)
        assert.equal(await attempt(world, session), 'queued')
        const state = await sessionState(world.pool, session.attempt)
        assert.equal(state.startup_timeouts, retry)
        assert.equal(state.native_session_id, null)
      }
      progress('always slow: last attempt')
      assert.equal(await attempt(world, session), 'failed')
      const failures = await failureCodes(world.pool, session.attempt)
      assert.ok(
        JSON.stringify(failures).includes('agent_admission_timeout'),
        JSON.stringify(failures),
      )
      // Each attempt's delayed request reached the fake CLI, so none was refused before it.
      const requests = await controlRequests(session.lineage)
      assert.equal(requests.filter((each) => each === 'initialize').length, MAX_STARTUP_RETRIES + 1)
      // Each attempt's guest greeted and its command was recorded before admission timed out.
      assert.equal(world.commandsRecorded(session), MAX_STARTUP_RETRIES + 1)
      await world.noGuestLeft()
      assertionPassed(t.name)
    },
  )

  test(
    'a CLI too slow to admit once is requeued once, then finishes',
    { skip: skip || smokeControl, timeout: 600_000 },
    async (t) => {
      const world = await smokeWorld(t, { sessions: 1, sessionLimit: sessionLimit() })
      const [session] = world.sessions
      await configureFakeCli(session.lineage, { admission: { ...SLOW, once: true } })
      assert.equal(await attempt(world, session), 'queued')
      assert.ok(await sessionFileExists(session.lineage, 'admission-held'))
      assert.equal((await sessionState(world.pool, session.attempt)).startup_timeouts, 1)
      progress('slow once: driving the requeued session')
      assert.equal(await attempt(world, session), 'finished')
      assert.deepEqual(await failureCodes(world.pool, session.attempt), [])
      assert.equal(world.commandsRecorded(session), 2)
      await world.noGuestLeft()
      assertionPassed(t.name)
    },
  )

  /**
   * The startup gate guards entry into the turn, before guest demand, until the first provider
   * reports its start (`admitted()` before `onStarted` in `coordinator.ts`). The first CLI is held
   * twice: at its `initialize` reply, then after admission (initialize, then MCP validation)
   * just before its `system/init`, the start report. No guest of the second turn may be created
   * through either hold. With `INTAKE_TEST_VM_CONTROL=1` the gate is bypassed
   * (`startupHoldMs: 0`) and the first window's assertion must fail, which the control asserts.
   */
  test(
    'a second turn starts no guest until the first turn held at admission reports its start',
    { skip, timeout: 600_000 },
    async (t) => {
      const world = await smokeWorld(t, {
        sessions: 2,
        sessionLimit: sessionLimit(),
        timing: smokeControl ? { startupHoldMs: 0 } : {},
      })
      const [first, second] = world.sessions
      await configureFakeCli(first.lineage, {
        admission: { subtype: 'initialize', release: 'release-admission' },
        holdStart: 'release-start',
        holdTurn: 'release-turn',
      })
      await configureFakeCli(second.lineage, {})
      const firstRun = world.run(first)

      // Readiness, checked only before the second turn's driver is entered.
      await within(
        (ms) => sessionFileExists(first.lineage, 'admission-held', ms),
        'the first CLI holds its admission reply',
        120_000,
      )
      assert.ok(world.bridge.turnCapacity() >= 2, `VM capacity ${world.bridge.turnCapacity()}`)
      await within(() => world.openOffers() > 0, 'an open lane offer on the route', 30_000)
      const since = await vmNow()
      const firstEntered = world.entered.get(first.attempt)!
      // The gate's own hold on the first turn ends here; no window may reach it.
      const gateExpiry = deadline(
        DEFAULT_TURN_TIMING.startupHoldMs - (performance.now() - firstEntered),
      )

      const secondRun = world.run(second)
      await within(
        () => world.entered.has(second.attempt),
        'the second turn enters the driver',
        30_000,
      )
      const secondEntered = world.entered.get(second.attempt)!
      // The second turn's guest starts with its lane's `go`, which the pass-through stamps.
      const secondLanes = () => world.lanesStartedAfter(secondEntered)
      const window = deadline(WINDOW_MS - (performance.now() - secondEntered))
      if (smokeControl) {
        // Bypassed, the second turn's lane is started, the relay launches its guest and the guest is
        // created, all inside the one window, while the first turn is still held at admission.
        let firstEnded = false
        void firstRun.finally(() => (firstEnded = true))
        await within(
          () => secondLanes().length > 0,
          'bypassed, the second turn starts a lane while the first is held',
          window,
        )
        const runId = await world.launchOn(secondLanes()[0], window)
        await within(
          async (ms) => (await createdOf(runId, since, ms)).length > 0,
          'bypassed, its guest is created inside the window',
          window,
        )
        assert.equal(firstEnded, false, 'the first turn was still running at the witness')
        assert.equal(world.started.has(first.attempt), false, 'the first turn was still held')
        assert.ok(
          await sessionFileExists(first.lineage, 'admission-held'),
          'the first CLI still holds its admission reply',
        )
        assert.equal(
          (await controlRequests(first.lineage)).includes('mcp_status'),
          false,
          'its admission got no further',
        )
        progress(`bypass: the second turn launched guest ${runId} early`)
        await writeSessionFile(first.lineage, 'release-admission')
        await writeSessionFile(first.lineage, 'release-start')
        await writeSessionFile(first.lineage, 'release-turn')
        const both = deadline(ATTEMPT_MS)
        assert.equal(await before(firstRun, both, 'the first turn finishes'), 'finished')
        await before(Promise.allSettled([secondRun]), both, 'the second turn ends')
        await world.noGuestLeft()
        assertionPassed(t.name)
        return
      }
      await delay(Math.max(0, window.remaining()))
      assert.deepEqual(
        secondLanes(),
        [],
        'no lane started for the second turn while the first is held at admission',
      )
      assert.equal(world.commandsRecorded(second), 0, 'no command of the second turn')
      progress('no launch while held at admission; releasing it to the start report')

      await writeSessionFile(first.lineage, 'release-admission')
      await within(
        (ms) => sessionFileExists(first.lineage, 'start-held', ms),
        'the first CLI is admitted and holds its start report',
        60_000,
      )
      assert.ok((await controlRequests(first.lineage)).includes('mcp_status'), 'MCP validation ran')
      assert.equal(world.started.has(first.attempt), false, 'no start report yet')
      const startHold = deadline(WINDOW_MS)
      await delay(WINDOW_MS)
      assert.ok(startHold.remaining() <= 0)
      assert.deepEqual(
        secondLanes(),
        [],
        'no lane started for the second turn while the first is admitted but has not reported its start',
      )
      assert.equal(world.commandsRecorded(second), 0, 'still no command of the second turn')
      assert.equal(world.started.has(first.attempt), false, 'the first start report is still held')
      assert.ok(gateExpiry.remaining() > 0, 'both windows ended inside the gate hold')

      await writeSessionFile(first.lineage, 'release-start')
      // Only the first start report may now release the gate, before the gate's own hold ends:
      // the second lane's `go` must follow the report's receipt, both on this test's clock.
      await within(
        () => world.started.has(first.attempt),
        'the first start report reaches the coordinator',
        gateExpiry,
      )
      await within(
        () => secondLanes().length > 0,
        'a lane started for the second turn before the gate hold ends',
        gateExpiry,
      )
      const reportAt = world.started.get(first.attempt)!
      const lane = secondLanes()[0]
      assert.ok(lane.goAt! > reportAt, 'the second lane started after the first start report')
      // Its launch and the guest's creation also fall before the gate's own hold ends.
      const runId = await world.launchOn(lane, gateExpiry)
      await within(
        async (ms) => (await createdOf(runId, since, ms)).length > 0,
        `the second turn's guest ${runId} is created before the gate hold ends`,
        gateExpiry,
      )
      await within(
        (ms) => sessionFileExists(first.lineage, 'turn-held', ms),
        'the first turn is held',
        30_000,
      )
      await within(
        async (ms) => (await controlRequests(second.lineage, ms)).includes('initialize'),
        'the second turn reaches admission',
        60_000,
      )
      assert.equal((await sessionState(world.pool, first.attempt)).session_state, 'running')
      await writeSessionFile(first.lineage, 'release-turn')
      const both = deadline(ATTEMPT_MS)
      assert.equal(await before(firstRun, both, 'the first turn finishes'), 'finished')
      assert.equal(await before(secondRun, both, 'the second turn finishes'), 'finished')
      assert.equal(world.commandsRecorded(first), 1, 'the first turn recorded its command')
      assert.equal(world.commandsRecorded(second), 1, 'the second turn recorded its command')
      await world.noGuestLeft()
      assertionPassed(t.name)
    },
  )
})
