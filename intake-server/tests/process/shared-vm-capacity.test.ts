import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { smokeWorld, type SmokeSession } from '../support/vm-smoke-world.ts'
import {
  failureCodes,
  guestContainers,
  heldSlot,
  progress,
  relayLanes,
  sessionLimit,
  sessionState,
  smokeControl,
  smokeMode,
  within,
} from '../support/vm-smoke.ts'

/**
 * `smoke.sh` mode `capacity` on the `controlled-lifecycle` runner, one case per binding limit,
 * each run against relays started with the lanes it needs. The controlled worker holds each turn
 * by its opening text until the test lets it finish. With `INTAKE_TEST_VM_CONTROL=1` the case's
 * limit is lifted and its first assertion must fail, which the control asserts.
 */
const skip = smokeMode !== 'capacity'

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
  assert.equal(await world.run(warmUp), 'finished')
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

/** Ends every held turn, drives the queued one again and checks nothing is left in the VM. */
async function releaseAll(
  world: Awaited<ReturnType<typeof capacityWorld>>,
  held: { session: SmokeSession; run: Promise<unknown> }[],
  extra: SmokeSession,
) {
  held.forEach(({ session }) => world.finish(session))
  for (const { run } of held) {
    assert.equal(await run, 'finished')
  }
  // A returned invocation doesn't restart itself; the runner is invoked again, as the
  // supervisor's wake sweep would.
  world.finish(extra)
  assert.equal(await world.world.run(extra), 'finished')
  await within(
    async () => (await guestContainers()).length === 0,
    'no guest container left',
    60_000,
  )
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
    const result = await world.world.run(extra)
    const state = await sessionState(world.world.pool, extra.attempt)
    if (smokeControl) {
      // Lifted, the extra session claims, so the case's first assertion fails.
      assert.notEqual(result === 'queued' && state.turn_count === '0', true)
      progress('control: the extra session claimed')
      await releaseAll(world, held, extra)
      return
    }
    assert.equal(result, 'queued')
    assert.equal(state.session_state, 'queued')
    assert.equal(state.turn_count, '0')
    assert.equal(state.native_session_id, null)
    assert.equal(await heldSlot(world.world.pool, extra.attempt), undefined)
    assert.deepEqual(await failureCodes(world.world.pool, extra.attempt), [])
    assert.equal(await world.admitted(world.rest), capacity, 'admitted turns never exceed it')
    progress('the extra session stayed queued; releasing')
    await releaseAll(world, held, extra)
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
    run.finally(() => (settled = true))
    await within(
      async () => {
        const state = await sessionState(world.world.pool, extra.attempt)
        claimed ||= state.session_state === 'running' && state.turn_count === '1'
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
        assert.equal(await each.run, 'finished')
      }
      return
    }
    assert.equal(await run, 'queued')
    assert.equal(claimed, true, 'the extra session claimed before it was requeued')
    const state = await sessionState(world.world.pool, extra.attempt)
    assert.equal(state.session_state, 'queued')
    assert.equal(state.turn_count, '0', 'its turn count is restored')
    assert.equal(state.native_session_id, null)
    assert.equal(await heldSlot(world.world.pool, extra.attempt), undefined)
    assert.deepEqual(await failureCodes(world.world.pool, extra.attempt), [])
    assert.equal(await world.admitted(world.rest), lanes, 'admitted turns never exceed the lanes')
    progress('the extra session was requeued; releasing')
    await releaseAll(world, held, extra)
  },
)
