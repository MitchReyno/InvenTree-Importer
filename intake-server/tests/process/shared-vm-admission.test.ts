import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { smokeWorld } from '../support/vm-smoke-world.ts'
import {
  configureFakeCli,
  controlRequests,
  createdBetween,
  failureCodes,
  guestContainers,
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

/**
 * `smoke.sh` mode `admission` on the `controlled-provider` runner. The fake CLI runs in its
 * `guest-tools` mode, so its `system/init` reports the built-ins the sealed manifest passes, and
 * delays its `initialize` reply past the 45 s admission bound (`claude-session-admission.ts`).
 */
const SLOW = { subtype: 'initialize', ms: 60_000 } as const
/** `MAX_STARTUP_RETRIES` in `session-runner.ts`. */
const MAX_STARTUP_RETRIES = 2
const skip = smokeMode !== 'admission'

test(
  'a CLI always too slow to admit is requeued for each counted retry, then fails for admission',
  { skip: skip || smokeControl, timeout: 900_000 },
  async (t) => {
    const world = await smokeWorld(t, { sessions: 1, sessionLimit: sessionLimit() })
    const [session] = world.sessions
    await configureFakeCli(session.job, { admission: SLOW })
    for (let retry = 1; retry <= MAX_STARTUP_RETRIES; retry++) {
      progress(`always slow: attempt ${retry}`)
      assert.equal(await world.run(session), 'queued')
      const state = await sessionState(world.pool, session.attempt)
      assert.equal(state.startup_timeouts, retry)
      assert.equal(state.native_session_id, null)
    }
    progress('always slow: last attempt')
    assert.equal(await world.run(session), 'failed')
    const failures = await failureCodes(world.pool, session.attempt)
    assert.ok(
      JSON.stringify(failures).includes('agent_admission_timeout'),
      JSON.stringify(failures),
    )
    // Each attempt's delayed request reached the fake CLI, so none was refused before it.
    const requests = await controlRequests(session.job)
    assert.equal(requests.filter((each) => each === 'initialize').length, MAX_STARTUP_RETRIES + 1)
  },
)

test(
  'a CLI too slow to admit once is requeued once, then finishes',
  { skip: skip || smokeControl, timeout: 600_000 },
  async (t) => {
    const world = await smokeWorld(t, { sessions: 1, sessionLimit: sessionLimit() })
    const [session] = world.sessions
    await configureFakeCli(session.job, { admission: { ...SLOW, once: true } })
    assert.equal(await world.run(session), 'queued')
    assert.ok(await sessionFileExists(session.job, 'admission-held'))
    assert.equal((await sessionState(world.pool, session.attempt)).startup_timeouts, 1)
    progress('slow once: driving the requeued session')
    assert.equal(await world.run(session), 'finished')
    assert.deepEqual(await failureCodes(world.pool, session.attempt), [])
  },
)

/**
 * The startup gate guards entry into the turn, before guest demand, until the first provider
 * reports its start. With `INTAKE_TEST_VM_CONTROL=1` the gate is bypassed (`startupHoldMs: 0`)
 * and the first window's assertion must fail, which the control asserts.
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
    await configureFakeCli(first.job, {
      admission: { subtype: 'initialize', release: 'release-admission' },
      holdTurn: 'release-turn',
    })
    await configureFakeCli(second.job, {})
    const firstRun = world.run(first)
    await within(
      () => sessionFileExists(first.job, 'admission-held'),
      'the first CLI holds its admission reply',
      120_000,
    )
    assert.ok(world.bridge.turnCapacity() >= 2, `VM capacity ${world.bridge.turnCapacity()}`)
    const firstContainers = new Set((await guestContainers()).map((each) => each.id))
    const since = await vmNow()
    const secondRun = world.run(second)
    await within(
      () => world.entered.has(second.attempt),
      'the second turn enters the driver',
      30_000,
    )
    const ofSecond = async () =>
      (await createdBetween(since, await vmNow())).filter((each) => !firstContainers.has(each.id))

    await delay(15_000)
    const early = await ofSecond()
    if (smokeControl) {
      assert.notDeepEqual(
        early,
        [],
        'bypassed, the second turn starts a guest while the first is held',
      )
      progress('bypass: the second turn launched a guest early')
      await writeSessionFile(first.job, 'release-admission')
      await writeSessionFile(first.job, 'release-turn')
      await Promise.allSettled([firstRun, secondRun])
      return
    }
    assert.deepEqual(early, [], 'no guest of the second turn while the first is held')
    progress('no early launch; releasing the first admission')

    await writeSessionFile(first.job, 'release-admission')
    // The first provider's start report: its session ID stored through `onStarted`.
    await within(
      async () => (await sessionState(world.pool, first.attempt)).native_session_id !== null,
      'the first turn reports its start',
      60_000,
    )
    await within(() => sessionFileExists(first.job, 'turn-held'), 'the first turn is held', 30_000)
    // Only now may the second turn's guest start and reach admission, with the first still live.
    await within(async () => (await ofSecond()).length > 0, 'a guest of the second turn', 60_000)
    await within(
      async () => (await controlRequests(second.job)).includes('initialize'),
      'the second turn reaches admission',
      60_000,
    )
    assert.equal((await sessionState(world.pool, first.attempt)).session_state, 'running')
    await writeSessionFile(first.job, 'release-turn')
    assert.equal(await firstRun, 'finished')
    assert.equal(await secondRun, 'finished')
    await within(
      async () => (await guestContainers()).length === 0,
      'no guest container left',
      60_000,
    )
  },
)
