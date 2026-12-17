import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import { StartupGate } from '#/agents/shared-vm/startup-gate.ts'
import { vmTurnCapacity, reportedMemory } from './turns/turn-capacity.ts'
import { memTotalBytes } from '#/agents/shared-vm/guest-memory.ts'
import { EventEmitter } from 'node:events'
import type { Socket } from 'node:net'
import { LaneOffers, offerRoute, outdatedOfferRoute } from '#/agents/shared-vm/lane-offers.ts'

useSystemClock()

describe('shared-vm-startup', () => {
  const MIB = 1024 * 1024

  test('a VM holds as many tool turns as fit beside its always-on services, at least one', () => {
    // What a Lima VM's kernel reports for 2, 4 and 8 GiB.
    assert.strictEqual(vmTurnCapacity(1878 * MIB), 1)
    assert.strictEqual(vmTurnCapacity(3930 * MIB), 3)
    assert.strictEqual(vmTurnCapacity(7990 * MIB), 7)
    assert.strictEqual(vmTurnCapacity(512 * MIB), 1)
    assert.strictEqual(vmTurnCapacity(undefined), 1)
  })

  test('only a plausible memory report is believed', () => {
    assert.strictEqual(reportedMemory(4096 * MIB), 4096 * MIB)
    for (const value of [undefined, '4294967296', 1.5, -1, 1024, 2 ** 60, Number.NaN]) {
      assert.strictEqual(reportedMemory(value), undefined, String(value))
    }
  })

  test('the guest reads MemTotal from /proc/meminfo', () => {
    const meminfo = 'MemTotal:        4024620 kB\nMemFree:          34000 kB\n'
    assert.strictEqual(memTotalBytes(meminfo), 4024620 * 1024)
    assert.strictEqual(memTotalBytes('MemFree: 1 kB\n'), undefined)
    assert.strictEqual(memTotalBytes('MemTotal: lots kB\n'), undefined)
  })

  test('a lane offer names a known route only', () => {
    assert.strictEqual(offerRoute('bench-lane/2 claude subscription tools'), 'claude:tools')
    assert.strictEqual(offerRoute('bench-lane/2 codex subscription plain'), 'codex:plain')
    assert.strictEqual(offerRoute('bench-lane/2 none none plain'), 'none:plain')
    assert.strictEqual(offerRoute('bench-lane/2 claude api_key plain'), 'claude-key:plain')
    assert.strictEqual(offerRoute('bench-lane/2 codex api_key tools'), 'codex-key:tools')
    for (const line of [
      'bench-lane/1 claude tools',
      'bench-lane/2 claude tools',
      'bench-lane/2 none none tools',
      'bench-lane/2 none subscription plain',
      'bench-lane/2 x subscription tools',
      'bench-lane/2 claude subscription tools ',
    ]) {
      assert.strictEqual(offerRoute(line), undefined, line)
    }
    // An older relay's offer is recognised, so it can be reported, and refused.
    assert.strictEqual(outdatedOfferRoute('bench-lane/1 claude tools'), 'claude:tools')
    assert.strictEqual(outdatedOfferRoute('bench-lane/2 claude subscription tools'), undefined)
  })

  test('the startup gate admits one at a time, in order', async () => {
    const gate = new StartupGate(10_000)
    const signal = new AbortController().signal
    const order: string[] = []
    const first = await gate.enter(signal, 1000)
    assert.ok(first)
    const second = gate.enter(signal, 1000).then((release) => {
      order.push('second')
      return release
    })
    const third = gate.enter(signal, 1000).then((release) => {
      order.push('third')
      return release
    })
    await delay(50)
    assert.deepEqual(order, [])
    first()
    // Releasing twice hands the gate on only once.
    first()
    ;(await second)!()
    ;(await third)!()
    assert.deepEqual(order, ['second', 'third'])
    // Free again: the next caller enters at once.
    assert.ok(await gate.enter(signal, 0))
  })

  test('the startup gate bounds a hold and a wait, and leaves on abort', async () => {
    const gate = new StartupGate(200)
    const signal = new AbortController().signal
    const held = await gate.enter(signal, 1000)
    assert.ok(held)
    // A start that never reports admission lets the next in once its hold ends.
    const next = await gate.enter(signal, 1000)
    assert.ok(next)
    // A wait shorter than the hold gives up.
    assert.strictEqual(await gate.enter(signal, 50), undefined)
    const aborted = new AbortController()
    const waiting = gate.enter(aborted.signal, 1000)
    aborted.abort(new Error('stopped'))
    await expect(waiting).rejects.toThrow(/stopped/)
    next()
    assert.ok(await gate.enter(signal, 0))
  })

  test('a waiter aborted as the gate is handed to it passes the gate on', async () => {
    const gate = new StartupGate(10_000)
    const signal = new AbortController().signal
    const first = await gate.enter(signal, 1000)
    const aborted = new AbortController()
    const handed = gate.enter(aborted.signal, 1000)
    const next = gate.enter(signal, 1000)
    first!()
    aborted.abort(new Error('stopped'))
    await expect(handed).rejects.toThrow(/stopped/)
    assert.ok(await next)
  })

  /** An offer connection whose close, as on a real socket, arrives only after `destroy` returns. */
  function fakeOffer(port: number) {
    const socket = new EventEmitter() as EventEmitter & { destroyed: boolean }
    Object.assign(socket, {
      remoteAddress: '127.0.0.1',
      remotePort: port,
      destroyed: false,
      destroy() {
        socket.destroyed = true
        setImmediate(() => socket.emit('close'))
      },
    })
    return socket as unknown as Socket
  }

  test('a guest stopped for a leaving waiter holds back every start before its close arrives', () => {
    const offers = new LaneOffers(8, 30_000)
    offers.add('claude:tools', fakeOffer(1))
    const leaving = offers.wait('claude:tools', 'default')
    assert.ok(offers.next(leaving))
    offers.leave(leaving)
    // Synchronously, before the stopped guest's close event: no start is pending, the stop isn't
    // a failed start for whoever waits next, and no route may start a guest yet.
    assert.strictEqual(offers.hasStarting('claude:tools'), false)
    assert.strictEqual(offers.failedStarts('claude:tools'), 0)
    offers.add('claude:tools', fakeOffer(2))
    offers.add('codex:tools', fakeOffer(3))
    const claude = offers.wait('claude:tools', 'default')
    const codex = offers.wait('codex:tools', 'default')
    assert.strictEqual(offers.next(claude), undefined)
    assert.strictEqual(offers.next(codex), undefined)
    offers.leave(claude)
    offers.leave(codex)
  })

  test('a relay closing before greeting counts as a failed start and holds all routes', (t) => {
    const time = manualClock(1_000, 1_700_000_000_000)
    useClock(t, time.clock)
    const offers = new LaneOffers(8, 30_000)
    const socket = fakeOffer(4)
    offers.add('claude:tools', socket)
    const waiter = offers.wait('claude:tools', 'default')
    assert.ok(offers.next(waiter))
    socket.emit('close')
    assert.strictEqual(offers.failedStarts('claude:tools'), 1)
    assert.strictEqual(offers.hasStarting('claude:tools'), false)
    const other = offers.wait('codex:plain', 'default')
    const codex = fakeOffer(5)
    offers.add('codex:plain', codex)
    // Wall-clock jumps do not cut short or stretch the monotonic hold.
    time.stepWall(60_000)
    time.advance(15_000)
    assert.strictEqual(offers.next(other), undefined)
    offers.leave(waiter)
    time.stepWall(-120_000)
    time.advance(14_999)
    assert.strictEqual(offers.next(other), undefined)
    time.advance(1)
    assert.strictEqual(offers.next(other), codex)
    offers.leave(other)
  })

  test('each waiter gets one guest at a time, started with its own selector, and only for it', () => {
    const offers = new LaneOffers(8, 30_000)
    for (const port of [5, 6, 7]) {
      offers.add('claude:plain', fakeOffer(port))
    }
    const turn = offers.wait('claude:plain', 'default')
    const probe = offers.wait('claude:plain', 'probe')
    const forTurn = offers.next(turn)!
    // Polling again starts no second guest while the first is starting.
    assert.strictEqual(offers.next(turn), undefined)
    const forProbe = offers.next(probe)!
    assert.notStrictEqual(forTurn, forProbe)
    assert.strictEqual(offers.startedFor('127.0.0.1:5'), turn)
    assert.strictEqual(offers.startedFor('127.0.0.1:6'), probe)
    assert.strictEqual(turn.selector, 'default')
    assert.strictEqual(probe.selector, 'probe')
    // Once admitted, a guest no longer counts as starting, and the waiter may ask for another.
    offers.admitted('127.0.0.1:5')
    assert.strictEqual(offers.startedFor('127.0.0.1:5'), undefined)
    // A waiter that has left starts nothing more.
    offers.leave(turn)
    assert.strictEqual(offers.next(turn), undefined)
    offers.leave(probe)
  })
})
