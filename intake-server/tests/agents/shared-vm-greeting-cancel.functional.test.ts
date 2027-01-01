import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { smokeWorld } from '../support/vm-smoke-world.ts'
import {
  assertionPassed,
  before,
  containerLogs,
  deadline,
  guestContainers,
  guestNames,
  lifecycleSince,
  heldSlot,
  progress,
  sessionLimit,
  sessionState,
  setGreetingHold,
  smokeMode,
  vmNow,
  within,
} from '../support/vm-smoke.ts'
import { describe } from 'node:test'

useSystemClock()

describe('shared-vm-greeting-cancel', () => {
  /** Cancellation comes within this of the held turn's driver entry, and removal within the next. */
  const CANCEL_BY_MS = 15_000
  const REMOVAL_MS = 10_000
  const FINISH_MS = 120_000

  /**
   * `smoke.sh` mode `greeting-cancel` on the `controlled-greeting` runner, whose entrypoint holds a
   * turn's greeting peer before `guest-main.ts` while the VM-side hold marker exists. The controlled
   * worker holds the sibling by its opening text until the test lets it finish.
   */
  test(
    'a turn cancelled while its guest is held before greeting has its containers removed',
    { skip: smokeMode !== 'greeting-cancel', timeout: 300_000 },
    async (t) => {
      let finishSibling = false
      const world = await smokeWorld(t, {
        sessions: 3,
        sessionLimit: sessionLimit(),
        text: () => 'lifecycle-sibling',
        nextDelivery: async (attempt) =>
          finishSibling || attempt === warmUp.attempt
            ? { text: 'finish sibling', seq: 1n }
            : undefined,
      })
      const [warmUp, sibling, held] = world.sessions
      world.own(() => setGreetingHold(false))
      // The bridge reports a capacity of one until a guest greets with its memory, which would hold
      // the second turn in its claim; a finished warm-up turn primes it, as in the capacity mode.
      assert.equal(
        await before(world.run(warmUp), deadline(FINISH_MS), 'the warm-up turn'),
        'finished',
      )
      assert.ok(world.bridge.turnCapacity() >= 2, `VM capacity ${world.bridge.turnCapacity()}`)
      const siblingRun = world.run(sibling)
      await within(
        () => world.entered.has(sibling.attempt),
        'the sibling enters the driver',
        30_000,
      )
      const siblingEntered = world.entered.get(sibling.attempt)!
      // The sibling has greeted once its command is recorded (`turn_child` goes from `none`, set at
      // the claim, to `vm`); `running` is set before greeting.
      await within(
        async () => (await heldSlot(world.pool, sibling.attempt))?.turn_child === 'vm',
        'the sibling greets',
        120_000,
      )
      const siblingRunId = await world.launchOn(world.lanesStartedAfter(siblingEntered)[0], 10_000)
      // Its start report releases the startup gate, which would otherwise hold the next turn
      // before it asks for a guest.
      await within(
        () => world.started.has(sibling.attempt),
        'the sibling reports its start',
        120_000,
      )
      await setGreetingHold(true)
      // Guests start only on demand, but one of this run's started before the hold (a probe's, or
      // a spare) and left idle would carry the held turn past the barrier. So the held turn starts
      // only once the sibling's three containers are the only ones left of this run's launches.
      const ours = async (ms?: number) => {
        const names = new Set((await world.launches()).flatMap((each) => guestNames(each.runId)))
        return (await guestContainers(ms)).filter((each) => names.has(each.name))
      }
      let guests: string[] = []
      await within(
        async (ms) => {
          guests = (await ours(ms)).map((each) => each.name).sort()
          return guests.join() === guestNames(siblingRunId).sort().join()
        },
        "only the sibling's guest left of this run's launches",
        30_000,
      )
      progress(`sibling greeted; hold set; guests ${guests.join(', ')}; starting the held turn`)

      // The engine's event log from here on records the held turn's containers' lifecycles.
      const since = await vmNow()
      const heldRun = world.run(held)
      await within(() => world.entered.has(held.attempt), 'the held turn enters the driver', 30_000)
      const heldEntered = world.entered.get(held.attempt)!
      // From driver entry: by the time it passes the turn must be cancelled.
      const cancelBy = deadline(CANCEL_BY_MS - (performance.now() - heldEntered))
      // The launch on the held turn's lane names its three containers: `<name>`, `-egress`, `-peer`.
      await within(
        () => world.lanesStartedAfter(heldEntered).length > 0,
        'a lane started for the held turn',
        cancelBy,
      )
      const name = guestNames(
        await world.launchOn(world.lanesStartedAfter(heldEntered)[0], cancelBy.remaining()),
      )[0]
      await within(
        async (ms) => (await guestContainers(ms)).some((each) => each.name === `${name}-peer`),
        'the held turn has a greeting peer',
        cancelBy,
      )
      const containers = await before(guestContainers(), cancelBy, 'its containers')
      const peer = containers.find((each) => each.name === `${name}-peer`)!
      assert.ok(
        containers.some((each) => each.name === name),
        'its worker runs',
      )
      assert.ok(
        containers.some((each) => each.name === `${name}-egress`),
        'its egress runs',
      )
      await within(
        async (ms) => (await containerLogs(peer.id, ms)).split('\n').includes('held'),
        'the peer reports it is held',
        cancelBy,
      )
      assert.equal(
        (await before(heldSlot(world.pool, held.attempt), cancelBy, 'its slot'))?.turn_child,
        'none',
        'no greeting: no command on its slot',
      )
      assert.equal(world.commandsRecorded(held), 0, 'no greeting: no command recorded')
      // Each of the three was created and started by this launch, and none has exited.
      const lifecycle = await before(
        lifecycleSince(since, cancelBy.remaining()),
        cancelBy,
        'events',
      )
      const ids = new Map<string, string>()
      for (const each of guestNames(name.slice('bench-tool-'.length))) {
        const created = lifecycle.filter(
          (event) => event.name === each && event.action === 'create',
        )
        assert.equal(created.length, 1, `${each} created once`)
        const id = created[0].id
        ids.set(each, id)
        const actions = lifecycle.filter((event) => event.id === id).map((event) => event.action)
        assert.ok(actions.includes('start'), `${each} started`)
        assert.ok(!actions.includes('die'), `${each} has not exited before cancellation`)
      }
      // The removal bound starts before the cancellation request, which must start in time.
      const removal = deadline(REMOVAL_MS)
      assert.ok(cancelBy.remaining() > 0, `cancelled within ${CANCEL_BY_MS} ms of driver entry`)
      await world.cancel(held)
      progress('held peer seen; cancelled')
      // Well inside the 45 s tool-worker peer wait, so only cancellation can remove them in time:
      // the three containers that were running, by ID, are destroyed.
      await within(
        async (ms) => {
          const destroyed = new Set(
            (await lifecycleSince(since, ms))
              .filter((event) => event.action === 'destroy')
              .map((event) => event.id),
          )
          return [...ids.values()].every((id) => destroyed.has(id))
        },
        'the held turn’s running peer, worker and egress are removed',
        removal,
      )
      assert.equal(await before(heldRun, deadline(FINISH_MS), 'the held turn settles'), 'cancelled')
      assert.equal((await sessionState(world.pool, held.attempt)).session_state, 'cancelled')
      assert.equal(await heldSlot(world.pool, held.attempt), undefined, 'its slot is released')
      assert.equal(world.commandsRecorded(held), 0, 'still no command of the held turn')

      await setGreetingHold(false)
      finishSibling = true
      assert.equal(
        await before(siblingRun, deadline(FINISH_MS), 'the sibling finishes'),
        'finished',
      )
      assert.equal(world.commandsRecorded(sibling), 1, 'the sibling recorded its command')
      await world.noGuestLeft()
      assertionPassed(t.name)
    },
  )
})
