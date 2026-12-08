import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { smokeWorld } from '../support/vm-smoke-world.ts'
import {
  configureFakeCli,
  controlRequests,
  createdBetween,
  guestContainers,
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
        : { startupHoldMs: 120_000, startupWaitMs: 180_000 },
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
      () => sessionFileExists(first.job, 'admission-held'),
      'the first CLI reaches its held admission reply',
      120_000,
    )
    assert.ok((await controlRequests(first.job)).includes('initialize'))
    assert.ok(sessionLimit() >= 2)
    assert.ok(world.bridge.turnCapacity() >= 2, `VM capacity ${world.bridge.turnCapacity()}`)
    const firstContainers = new Set((await guestContainers()).map((each) => each.id))
    progress('first turn held at admission; starting the second')

    const since = await vmNow()
    const secondRun = world.run(second)
    await within(
      () => world.entered.has(second.attempt),
      'the second turn enters the driver',
      30_000,
    )
    const ofSecond = async () =>
      (await createdBetween(since, await vmNow())).filter((each) => !firstContainers.has(each.id))

    if (smokeControl) {
      // Bypassed, the second turn's guest starts inside the window.
      await within(
        async () => (await ofSecond()).length > 0,
        'a guest of the second turn',
        WINDOW_MS,
      )
      progress('bypass: the second turn launched a guest')
      await world.cancel(second)
      await writeSessionFile(first.job, 'release-admission')
      await writeSessionFile(first.job, 'release-turn')
      await secondRun
      assert.equal(await firstRun, 'finished')
      return
    }

    await delay(WINDOW_MS)
    assert.deepEqual(await ofSecond(), [], 'no guest of the second turn while the first is held')
    progress('no launch in the window; cancelling the second turn')

    await world.cancel(second)
    const cancelledBy = Date.now() + SETTLE_MS
    assert.equal(await secondRun, 'cancelled')
    assert.ok(Date.now() <= cancelledBy, 'the second turn settles within 10 s')
    const state = await sessionState(world.pool, second.attempt)
    assert.equal(state.session_state, 'cancelled')
    assert.equal(await heldSlot(world.pool, second.attempt), undefined, 'its slot is released')
    assert.deepEqual(await ofSecond(), [], 'still no guest of the second turn')
    // The first turn is still held at its admission reply when the second settles.
    const firstState = await sessionState(world.pool, first.attempt)
    assert.equal(firstState.session_state, 'running')
    assert.equal(firstState.native_session_id, null, 'the first turn has not started')

    await writeSessionFile(first.job, 'release-admission')
    await within(
      async () => (await sessionState(world.pool, first.attempt)).native_session_id !== null,
      'the first turn starts',
      60_000,
    )
    await writeSessionFile(first.job, 'release-turn')
    assert.equal(await firstRun, 'finished')
    await within(
      async () => (await guestContainers()).length === 0,
      'no guest container left',
      60_000,
    )
  },
)
