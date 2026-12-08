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
  noGuestLeft,
  heldSlot,
  progress,
  sessionLimit,
  sessionState,
  setGreetingHold,
  smokeMode,
  within,
} from '../support/vm-smoke.ts'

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
    // The sibling has greeted once its command is recorded (`turn_child` goes from `none`, set at
    // the claim, to `vm`); `running` is set before greeting.
    await within(
      async () => (await heldSlot(world.pool, sibling.attempt))?.turn_child === 'vm',
      'the sibling greets',
      120_000,
    )
    // Its start report releases the startup gate, which would otherwise hold the next turn
    // before it asks for a guest.
    await within(
      async () => (await sessionState(world.pool, sibling.attempt)).native_session_id !== null,
      'the sibling reports its start',
      120_000,
    )
    await setGreetingHold(true)
    // Guests start only on demand, but one started before the hold (a probe's, or a spare) and
    // left idle would carry the held turn past the barrier. So the held turn starts only once
    // the sibling's three containers are the VM's only guests.
    let guests: string[] = []
    await within(
      async (ms) => {
        guests = (await guestContainers(ms)).map((each) => each.name)
        const turns = new Set(guests.map((each) => each.replace(/-(peer|egress)$/, '')))
        return turns.size === 1 && guests.length === 3
      },
      "only the sibling's guest in the VM",
      30_000,
    )
    const siblingContainers = new Set((await guestContainers()).map((each) => each.id))
    progress(`sibling greeted; hold set; guests ${guests.join(', ')}; starting the held turn`)

    const heldRun = world.run(held)
    await within(() => world.entered.has(held.attempt), 'the held turn enters the driver', 30_000)
    // From driver entry: by the time it passes the turn must be cancelled.
    const cancelBy = deadline(CANCEL_BY_MS - (performance.now() - world.entered.get(held.attempt)!))
    // The launcher's three containers for the held turn: `<name>`, `<name>-egress`, `<name>-peer`.
    let name = ''
    await within(
      async (ms) => {
        const peer = (await guestContainers(ms)).find(
          (each) => !siblingContainers.has(each.id) && each.name.endsWith('-peer'),
        )
        name = peer ? peer.name.slice(0, -'-peer'.length) : ''
        return name !== ''
      },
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
    // The removal bound starts before the cancellation request, which must start in time.
    const removal = deadline(REMOVAL_MS)
    assert.ok(cancelBy.remaining() > 0, `cancelled within ${CANCEL_BY_MS} ms of driver entry`)
    await world.cancel(held)
    progress('held peer seen; cancelled')
    // Well inside the 45 s tool-worker peer wait, so only cancellation can remove them in time.
    await within(
      async (ms) =>
        !(await guestContainers(ms)).some(
          (each) => each.name === name || each.name.startsWith(`${name}-`),
        ),
      'the held turn’s peer, worker and egress are removed',
      removal,
    )
    assert.equal(await before(heldRun, deadline(FINISH_MS), 'the held turn settles'), 'cancelled')
    assert.equal((await sessionState(world.pool, held.attempt)).session_state, 'cancelled')
    assert.equal(await heldSlot(world.pool, held.attempt), undefined, 'its slot is released')
    assert.equal(world.commandsRecorded(held), 0, 'still no command of the held turn')

    await setGreetingHold(false)
    finishSibling = true
    assert.equal(await before(siblingRun, deadline(FINISH_MS), 'the sibling finishes'), 'finished')
    assert.equal(world.commandsRecorded(sibling), 1, 'the sibling recorded its command')
    await noGuestLeft()
    assertionPassed(t.name)
  },
)
