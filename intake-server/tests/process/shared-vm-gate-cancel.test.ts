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
  guestContainers,
  noGuestLeft,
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
    await configureFakeCli(first.job, {
      admission: { subtype: 'initialize', release: 'release-admission' },
      holdTurn: 'release-turn',
    })
    await configureFakeCli(second.job, {})
    const firstRun = world.run(first)

    // Readiness, checked only before the second turn's driver is entered.
    await within(
      (ms) => sessionFileExists(first.job, 'admission-held', ms),
      'the first CLI reaches its held admission reply',
      120_000,
    )
    assert.ok((await controlRequests(first.job)).includes('initialize'))
    assert.ok(sessionLimit() >= 2)
    assert.ok(world.bridge.turnCapacity() >= 2, `VM capacity ${world.bridge.turnCapacity()}`)
    await within(() => world.openOffers() > 0, 'an open lane offer on the route', 30_000)
    const firstContainers = new Set((await guestContainers()).map((each) => each.id))
    const since = await vmNow()
    const ofSecond = async (ms?: number) =>
      (await createdSince(since, ms)).filter((each) => !firstContainers.has(each.id))
    progress('first turn held at admission; starting the second')

    const secondRun = world.run(second)
    await within(
      () => world.entered.has(second.attempt),
      'the second turn enters the driver',
      30_000,
    )
    const window = deadline(WINDOW_MS - (performance.now() - world.entered.get(second.attempt)!))

    if (smokeControl) {
      // Bypassed, the second turn's guest starts inside the window.
      await within(
        async (ms) => (await ofSecond(ms)).length > 0,
        'a guest of the second turn',
        window,
      )
      progress('bypass: the second turn launched a guest')
      await world.cancel(second)
      await writeSessionFile(first.job, 'release-admission')
      await writeSessionFile(first.job, 'release-turn')
      const finish = deadline(FINISH_MS)
      await before(secondRun, finish, 'the second turn ends')
      assert.equal(await before(firstRun, finish, 'the first turn finishes'), 'finished')
      await noGuestLeft()
      assertionPassed(t.name)
      return
    }

    await delay(Math.max(0, window.remaining()))
    assert.deepEqual(await ofSecond(), [], 'no guest of the second turn while the first is held')
    assert.equal(world.commandsRecorded(second), 0, 'no command of the second turn')
    progress('no launch in the window; cancelling the second turn')

    // The first turn's gate hold outlasts settlement, so only cancellation can end the wait.
    const firstHeld = performance.now() - world.entered.get(first.attempt)!
    assert.ok(firstHeld + SETTLE_MS < STARTUP_HOLD_MS, `the gate hold has ${firstHeld} ms used`)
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
    assert.deepEqual(
      await before(ofSecond(settle.remaining()), settle, 'its guests'),
      [],
      'still no guest of the second turn',
    )
    // The first turn is still held at its admission reply when the second settles.
    const firstState = await before(sessionState(world.pool, first.attempt), settle, 'the first')
    assert.equal(firstState.session_state, 'running')
    assert.equal(firstState.native_session_id, null, 'the first turn has not started')

    await writeSessionFile(first.job, 'release-admission')
    await within(
      async () => (await sessionState(world.pool, first.attempt)).native_session_id !== null,
      'the first turn starts',
      60_000,
    )
    await writeSessionFile(first.job, 'release-turn')
    assert.equal(await before(firstRun, deadline(FINISH_MS), 'the first turn finishes'), 'finished')
    assert.equal(world.commandsRecorded(first), 1, 'the first turn recorded its command')
    await noGuestLeft()
    assertionPassed(t.name)
  },
)
