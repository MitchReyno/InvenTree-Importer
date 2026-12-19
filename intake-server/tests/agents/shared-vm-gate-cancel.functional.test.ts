import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { smokeWorld } from '../support/vm-smoke-world.ts'
import {
  assertionPassed,
  before,
  configureFakeCli,
  controlRequests,
  createdSince,
  deadline,
  guestNames,
  heldSlot,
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

describe('shared-vm-gate-cancel', () => {
  /** How long the second turn's driver is watched for a guest launch, then how long settling may take. */
  const WINDOW_MS = 15_000
  const SETTLE_MS = 10_000
  /** How long the first turn may take to finish once released. */
  const FINISH_MS = 120_000
  /** The gate's hold on the first turn, from its driver entry, in the normal run. */
  const STARTUP_HOLD_MS = 120_000

  /**
   * `smoke.sh` mode `gate-cancel` on the `controlled-provider` runner: a turn held at the startup
   * gate behind a sibling held at its delayed admission reply, cancelled there. With
   * `INTAKE_TEST_VM_CONTROL=1` the gate is bypassed (`startupHoldMs: 0`), and the second turn's
   * guest must start inside the same window instead.
   */
  test(
    'a turn cancelled at the startup gate settles cancelled while its sibling holds the gate',
    { skip: smokeMode !== 'gate-cancel', timeout: 300_000 },
    async (t) => {
      const world = await smokeWorld(t, {
        sessions: 2,
        sessionLimit: sessionLimit(),
        // Both gate deadlines outlast the whole observation and settlement, so neither can wake
        // the second turn and pass as its cancellation.
        timing: smokeControl
          ? { startupHoldMs: 0 }
          : { startupHoldMs: STARTUP_HOLD_MS, startupWaitMs: 180_000 },
      })
      const [first, second] = world.sessions
      await configureFakeCli(first.lineage, {
        admission: { subtype: 'initialize', release: 'release-admission' },
        holdTurn: 'release-turn',
      })
      await configureFakeCli(second.lineage, {})
      const firstRun = world.run(first)

      // Readiness, checked only before the second turn's driver is entered.
      await within(
        (ms) => sessionFileExists(first.lineage, 'admission-held', ms),
        'the first CLI reaches its held admission reply',
        120_000,
      )
      assert.ok((await controlRequests(first.lineage)).includes('initialize'))
      assert.ok(sessionLimit() >= 2)
      assert.ok(world.bridge.turnCapacity() >= 2, `VM capacity ${world.bridge.turnCapacity()}`)
      await within(() => world.openOffers() > 0, 'an open lane offer on the route', 30_000)
      const since = await vmNow()
      const firstEntered = world.entered.get(first.attempt)!
      progress('first turn held at admission; starting the second')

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
      assert.ok((await world.claims(second)) >= 1, 'the second turn claimed its slot')

      if (smokeControl) {
        // Bypassed, the second turn's lane is started, the relay launches its guest and the guest is
        // created, all inside the one window, while the first turn is still held at admission.
        let firstEnded = false
        void firstRun.finally(() => (firstEnded = true))
        await within(() => secondLanes().length > 0, 'a lane started for the second turn', window)
        const runId = await world.launchOn(secondLanes()[0], window)
        await within(
          async (ms) => {
            const names = guestNames(runId)
            return (await createdSince(since, ms)).some((each) => names.includes(each.name))
          },
          `the second turn's guest ${runId} is created inside the window`,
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
        progress(`bypass: the second turn launched guest ${runId}`)
        await world.cancel(second)
        await writeSessionFile(first.lineage, 'release-admission')
        await writeSessionFile(first.lineage, 'release-turn')
        const finish = deadline(FINISH_MS)
        await before(secondRun, finish, 'the second turn ends')
        assert.equal(await before(firstRun, finish, 'the first turn finishes'), 'finished')
        await world.noGuestLeft()
        assertionPassed(t.name)
        return
      }

      await delay(Math.max(0, window.remaining()))
      assert.deepEqual(
        secondLanes(),
        [],
        'no lane started for the second turn while the first is held',
      )
      assert.equal(world.commandsRecorded(second), 0, 'no command of the second turn')
      progress('no launch in the window; cancelling the second turn')

      // The first turn's gate hold outlasts settlement, so only cancellation can end the wait.
      const gateExpiry = STARTUP_HOLD_MS - (performance.now() - firstEntered)
      assert.ok(gateExpiry > SETTLE_MS, `the gate hold has ${gateExpiry} ms left`)
      // The settlement bound starts before the cancellation request.
      const settle = deadline(SETTLE_MS)
      await world.cancel(second)
      assert.equal(await before(secondRun, settle, 'the second turn settles'), 'cancelled')
      const state = await before(sessionState(world.pool, second.attempt), settle, 'its state')
      assert.equal(state.session_state, 'cancelled')
      assert.equal(
        await before(heldSlot(world.pool, second.attempt), settle, 'its slot'),
        undefined,
        'its slot is released',
      )
      assert.equal(world.commandsRecorded(second), 0, 'no command of the second turn')
      assert.deepEqual(secondLanes(), [], 'still no lane started for the second turn')
      // The first turn is still held at its admission reply when the second settles.
      assert.equal(world.started.has(first.attempt), false, 'the first turn has not started')
      const firstState = await before(sessionState(world.pool, first.attempt), settle, 'the first')
      assert.equal(firstState.session_state, 'running')

      await writeSessionFile(first.lineage, 'release-admission')
      await within(() => world.started.has(first.attempt), 'the first turn starts', 60_000)
      await writeSessionFile(first.lineage, 'release-turn')
      assert.equal(
        await before(firstRun, deadline(FINISH_MS), 'the first turn finishes'),
        'finished',
      )
      assert.equal(world.commandsRecorded(first), 1, 'the first turn recorded its command')
      await world.noGuestLeft()
      assertionPassed(t.name)
    },
  )
})
