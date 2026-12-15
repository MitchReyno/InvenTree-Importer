import { useSystemClock } from '#test/support/clocks.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { smokeWorld, type SmokeSession } from '../support/vm-smoke-world.ts'
import {
  assertionPassed,
  before,
  deadline,
  failureCodes,
  heldSlot,
  progress,
  relayLanes,
  sessionLimit,
  sessionState,
  smokeControl,
  smokeMode,
  within,
} from '../support/vm-smoke.ts'
import { describe } from 'node:test'

useSystemClock()

describe('shared-vm-capacity', () => {
  /**
   * `smoke.sh` mode `capacity` on the `controlled-lifecycle` runner, one case per binding limit,
   * each run against relays started with the lanes it needs. The controlled worker holds each turn
   * by its opening text until the test lets it finish. With `INTAKE_TEST_VM_CONTROL=1` the case's
   * limit is lifted and its first assertion must fail, which the control asserts.
   */
  const skip = smokeMode !== 'capacity'
  /** How long one invocation of the runner may take: a slot wait, a guest's start and its end. */
  const RUN_MS = 300_000

  /** Awaits an invocation's result, bounded from just before the wait. */
  function resultOf<T>(run: Promise<T>, what: string) {
    const by = deadline(RUN_MS)
    return before(run, by, what)
  }

  async function capacityWorld(t: TestContext, options: { turnCapacity?: number }) {
    const finished = new Set<string>()
    const limit = sessionLimit()
    const world = await smokeWorld(t, {
      sessions: limit + 2,
      sessionLimit: limit,
      text: () => 'lifecycle-sibling',
      nextDelivery: async (attempt) =>
        finished.has(attempt) ? { text: 'finish sibling', seq: 1n } : undefined,
      ...(options.turnCapacity === undefined ? {} : { turnCapacity: () => options.turnCapacity! }),
    })
    const [warmUp, ...rest] = world.sessions
    // The bridge reports a capacity of one until a guest greets with its memory.
    finished.add(warmUp.attempt)
    assert.equal(await resultOf(world.run(warmUp), 'the warm-up turn'), 'finished')
    const capacity = world.bridge.turnCapacity()
    progress(`VM capacity ${capacity}, relay lanes ${relayLanes()}, session limit ${limit}`)
    /** Admitted guest turns: those whose provider start was reported. */
    const admitted = async (sessions: SmokeSession[]) => {
      let count = 0
      for (const session of sessions) {
        if ((await sessionState(world.pool, session.attempt)).native_session_id) {
          count += 1
        }
      }
      return count
    }
    const finish = (session: SmokeSession) => finished.add(session.attempt)
    return { world, rest, capacity, admitted, finish }
  }

  /**
   * Ends every held turn, then the extra one: `extraRun`, its invocation still running, if given; a
   * returned invocation is driven again. Then checks nothing is left in the VM.
   */
  async function releaseAll(
    world: Awaited<ReturnType<typeof capacityWorld>>,
    held: { session: SmokeSession; run: Promise<unknown> }[],
    extra: SmokeSession,
    extraRun?: Promise<unknown>,
  ) {
    held.forEach(({ session }) => world.finish(session))
    world.finish(extra)
    for (const { session, run } of held) {
      assert.equal(await resultOf(run, 'a held turn finishes'), 'finished')
      assert.ok(world.world.commandsRecorded(session) >= 1, 'a held turn recorded its command')
    }
    // A returned invocation doesn't restart itself; the runner is invoked again, as the
    // supervisor's wake sweep would.
    if ((await resultOf(Promise.resolve(extraRun), 'the extra invocation')) !== 'finished') {
      assert.equal(await resultOf(world.world.run(extra), 'the extra session'), 'finished')
    }
    await world.world.noGuestLeft()
  }

  test(
    'with VM capacity binding, an extra session stays queued without claiming',
    { skip, timeout: 900_000 },
    async (t) => {
      const limit = sessionLimit()
      const world = await capacityWorld(t, smokeControl ? { turnCapacity: limit } : {})
      const capacity = world.capacity
      assert.ok(capacity < relayLanes() && capacity < limit, 'VM capacity must bind strictly')
      const held = world.rest.slice(0, capacity).map((session) => ({
        session,
        run: world.world.run(session),
      }))
      await within(
        async () => (await world.admitted(world.rest)) === capacity,
        'the held turns admitted',
        180_000,
      )
      const extra = world.rest[capacity]
      if (smokeControl) {
        // Lifted, the extra session claims, so the case's first assertion fails. Its turn then
        // waits for a guest the VM's own capacity holds back, so it is not awaited until release.
        const run = world.world.run(extra)
        let settled = false
        run.then(
          () => (settled = true),
          () => (settled = true),
        )
        await within(
          async () => {
            const state = await sessionState(world.world.pool, extra.attempt)
            return settled || (state.session_state === 'running' && state.turn_count === '1')
          },
          'the extra session claims',
          120_000,
        )
        // Every committed claim is logged by a trigger, so this sees one a requeue later undid.
        assert.ok((await world.world.claims(extra)) >= 1, 'lifted, the extra session claimed')
        progress('control: the extra session claimed')
        await releaseAll(world, held, extra, run)
        assertionPassed(t.name)
        return
      }
      const result = await resultOf(world.world.run(extra), 'the extra invocation')
      const state = await sessionState(world.world.pool, extra.attempt)
      // Logged at every commit through the whole invocation, not read from its end state: a claim
      // undone by a requeue before dispatch leaves the same end state.
      assert.equal(await world.world.claims(extra), 0, 'the extra session never claimed a slot')
      assert.equal(result, 'queued')
      assert.equal(state.session_state, 'queued')
      assert.equal(state.turn_count, '0')
      assert.equal(state.native_session_id, null)
      assert.equal(await heldSlot(world.world.pool, extra.attempt), undefined)
      assert.deepEqual(await failureCodes(world.world.pool, extra.attempt), [])
      assert.equal(world.world.commandsRecorded(extra), 0, 'no command of the extra session')
      assert.equal(await world.admitted(world.rest), capacity, 'admitted turns never exceed it')
      progress('the extra session stayed queued; releasing')
      await releaseAll(world, held, extra)
      assertionPassed(t.name)
    },
  )

  test(
    'with relay lanes binding, an extra session claims and is requeued without a command',
    { skip, timeout: 900_000 },
    async (t) => {
      const limit = sessionLimit()
      const world = await capacityWorld(t, {})
      const lanes = relayLanes()
      if (!smokeControl) {
        assert.ok(lanes < world.capacity && lanes < limit, 'relay lanes must bind strictly')
      }
      const occupied = smokeControl ? Math.min(world.capacity, limit) - 1 : lanes
      const held = world.rest.slice(0, occupied).map((session) => ({
        session,
        run: world.world.run(session),
      }))
      await within(
        async () => (await world.admitted(world.rest)) === occupied,
        'the held turns admitted',
        180_000,
      )
      const extra = world.rest[occupied]
      const run = world.world.run(extra)
      let claimed = false
      let started = false
      let settled = false
      // Its slot while claimed: `none` until a command is recorded, `vm` once one is.
      let slotHeld = false
      let commanded = false
      run.finally(() => (settled = true))
      await within(
        async () => {
          const state = await sessionState(world.world.pool, extra.attempt)
          const slot = await heldSlot(world.world.pool, extra.attempt)
          claimed ||= state.session_state === 'running' && state.turn_count === '1'
          slotHeld ||= slot?.turn_child === 'none'
          commanded ||= slot?.turn_child === 'vm'
          started ||= state.native_session_id !== null
          return settled || started
        },
        'the extra session settles or starts',
        300_000,
      )
      if (smokeControl) {
        // Lifted, the extra session is admitted, so the case's first assertion fails.
        assert.equal(started, true)
        progress('control: the extra session was admitted')
        held.push({ session: extra, run })
        held.forEach(({ session }) => world.finish(session))
        for (const each of held) {
          assert.equal(await resultOf(each.run, 'a turn finishes'), 'finished')
        }
        await world.world.noGuestLeft()
        assertionPassed(t.name)
        return
      }
      assert.equal(await resultOf(run, 'the extra invocation'), 'queued')
      assert.equal(claimed, true, 'the extra session claimed before it was requeued')
      assert.equal(await world.world.claims(extra), 1, 'one committed claim of the extra session')
      assert.equal(slotHeld, true, 'its slot was seen held')
      assert.equal(commanded, false, 'no command was seen on its slot')
      // Counted at every call, so one recorded and cleared between the samples above is seen.
      assert.equal(world.world.commandsRecorded(extra), 0, 'no command of the extra session')
      const state = await sessionState(world.world.pool, extra.attempt)
      assert.equal(state.session_state, 'queued')
      assert.equal(state.turn_count, '0', 'its turn count is restored')
      assert.equal(state.native_session_id, null)
      assert.equal(await heldSlot(world.world.pool, extra.attempt), undefined)
      assert.deepEqual(await failureCodes(world.world.pool, extra.attempt), [])
      assert.equal(await world.admitted(world.rest), lanes, 'admitted turns never exceed the lanes')
      progress('the extra session was requeued; releasing')
      await releaseAll(world, held, extra)
      assertionPassed(t.name)
    },
  )
})
