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
  guestContainers,
  noGuestLeft,
  progress,
  sessionFileExists,
  sessionLimit,
  sessionState,
  smokeControl,
  smokeMode,
  vmNow,
  vmNowNs,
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
/** How long the second turn is watched for a guest while the first is held at each point. */
const WINDOW_MS = 15_000
/** One attempt: the 45 s admission bound, the guest's start and its removal. */
const ATTEMPT_MS = 150_000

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
    await configureFakeCli(session.job, { admission: SLOW })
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
    const requests = await controlRequests(session.job)
    assert.equal(requests.filter((each) => each === 'initialize').length, MAX_STARTUP_RETRIES + 1)
    // Each attempt's guest greeted and its command was recorded before admission timed out.
    assert.equal(world.commandsRecorded(session), MAX_STARTUP_RETRIES + 1)
    await noGuestLeft()
    assertionPassed(t.name)
  },
)

test(
  'a CLI too slow to admit once is requeued once, then finishes',
  { skip: skip || smokeControl, timeout: 600_000 },
  async (t) => {
    const world = await smokeWorld(t, { sessions: 1, sessionLimit: sessionLimit() })
    const [session] = world.sessions
    await configureFakeCli(session.job, { admission: { ...SLOW, once: true } })
    assert.equal(await attempt(world, session), 'queued')
    assert.ok(await sessionFileExists(session.job, 'admission-held'))
    assert.equal((await sessionState(world.pool, session.attempt)).startup_timeouts, 1)
    progress('slow once: driving the requeued session')
    assert.equal(await attempt(world, session), 'finished')
    assert.deepEqual(await failureCodes(world.pool, session.attempt), [])
    assert.equal(world.commandsRecorded(session), 2)
    await noGuestLeft()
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
    await configureFakeCli(first.job, {
      admission: { subtype: 'initialize', release: 'release-admission' },
      holdStart: 'release-start',
      holdTurn: 'release-turn',
    })
    await configureFakeCli(second.job, {})
    const firstRun = world.run(first)

    // Readiness, checked only before the second turn's driver is entered.
    await within(
      (ms) => sessionFileExists(first.job, 'admission-held', ms),
      'the first CLI holds its admission reply',
      120_000,
    )
    assert.ok(world.bridge.turnCapacity() >= 2, `VM capacity ${world.bridge.turnCapacity()}`)
    await within(() => world.openOffers() > 0, 'an open lane offer on the route', 30_000)
    const firstContainers = new Set((await guestContainers()).map((each) => each.id))
    const since = await vmNow()
    const ofSecond = async (ms?: number) =>
      (await createdSince(since, ms)).filter((each) => !firstContainers.has(each.id))

    const secondRun = world.run(second)
    await within(
      () => world.entered.has(second.attempt),
      'the second turn enters the driver',
      30_000,
    )
    const window = deadline(WINDOW_MS - (performance.now() - world.entered.get(second.attempt)!))
    if (smokeControl) {
      // Bypassed, the second turn's guest is created inside the window.
      await within(
        async (ms) => (await ofSecond(ms)).length > 0,
        'bypassed, a guest of the second turn while the first is held',
        window,
      )
      progress('bypass: the second turn launched a guest early')
      await writeSessionFile(first.job, 'release-admission')
      await writeSessionFile(first.job, 'release-start')
      await writeSessionFile(first.job, 'release-turn')
      await before(
        Promise.allSettled([firstRun, secondRun]),
        deadline(ATTEMPT_MS),
        'both turns end',
      )
      await noGuestLeft()
      assertionPassed(t.name)
      return
    }
    await delay(Math.max(0, window.remaining()))
    assert.deepEqual(
      await ofSecond(),
      [],
      'no guest of the second turn while the first is held at admission',
    )
    assert.equal(world.commandsRecorded(second), 0, 'no command of the second turn')
    progress('no launch while held at admission; releasing it to the start report')

    await writeSessionFile(first.job, 'release-admission')
    await within(
      (ms) => sessionFileExists(first.job, 'start-held', ms),
      'the first CLI is admitted and holds its start report',
      60_000,
    )
    assert.ok((await controlRequests(first.job)).includes('mcp_status'), 'MCP validation ran')
    assert.equal(
      (await sessionState(world.pool, first.attempt)).native_session_id,
      null,
      'no start report yet',
    )
    await delay(WINDOW_MS)
    assert.deepEqual(
      await ofSecond(),
      [],
      'no guest of the second turn while the first is admitted but has not reported its start',
    )
    assert.equal(world.commandsRecorded(second), 0, 'still no command of the second turn')
    assert.equal(
      (await sessionState(world.pool, first.attempt)).native_session_id,
      null,
      'the first start report is still held',
    )

    // Both windows ended inside the gate's own hold on the first turn, so only its start report
    // can have released the gate (`startupHoldMs`, from its driver entry).
    const firstHeld = performance.now() - world.entered.get(first.attempt)!
    assert.ok(firstHeld < DEFAULT_TURN_TIMING.startupHoldMs, `the gate hold used ${firstHeld} ms`)
    const released = await vmNowNs()
    await writeSessionFile(first.job, 'release-start')
    // The first provider's start report: its session ID stored through `onStarted`.
    await within(
      async () => (await sessionState(world.pool, first.attempt)).native_session_id !== null,
      'the first turn reports its start',
      60_000,
    )
    await within(
      (ms) => sessionFileExists(first.job, 'turn-held', ms),
      'the first turn is held',
      30_000,
    )
    // Only now may the second turn's guest start and reach admission, with the first still live.
    let secondGuests: Awaited<ReturnType<typeof ofSecond>> = []
    await within(
      async (ms) => {
        secondGuests = await ofSecond(ms)
        return secondGuests.length > 0
      },
      'a guest of the second turn',
      60_000,
    )
    for (const created of secondGuests) {
      assert.ok(
        created.timeNs >= released,
        `${created.name} created after the start report's release`,
      )
    }
    await within(
      async (ms) => (await controlRequests(second.job, ms)).includes('initialize'),
      'the second turn reaches admission',
      60_000,
    )
    assert.equal((await sessionState(world.pool, first.attempt)).session_state, 'running')
    await writeSessionFile(first.job, 'release-turn')
    const both = deadline(ATTEMPT_MS)
    assert.equal(await before(firstRun, both, 'the first turn finishes'), 'finished')
    assert.equal(await before(secondRun, both, 'the second turn finishes'), 'finished')
    assert.equal(world.commandsRecorded(first), 1, 'the first turn recorded its command')
    assert.equal(world.commandsRecorded(second), 1, 'the second turn recorded its command')
    await noGuestLeft()
    assertionPassed(t.name)
  },
)
