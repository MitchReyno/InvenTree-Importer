import { EventEmitter } from 'node:events'
import type { Socket } from 'node:net'
import { assert, describe, test } from 'vitest'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { LaneOffers, offerRoute, outdatedOfferRoute } from './lane-offers.ts'

useSystemClock()

describe('lane-offers', () => {
  test('a lane offer names a known route only', () => {
    assert.strictEqual(offerRoute('bench-lane/2 claude subscription tools'), 'claude:tools')
    assert.strictEqual(offerRoute('bench-lane/2 codex subscription tools'), 'codex:tools')
    assert.strictEqual(offerRoute('bench-lane/2 claude api_key tools'), 'claude-key:tools')
    assert.strictEqual(offerRoute('bench-lane/2 codex api_key tools'), 'codex-key:tools')
    for (const line of [
      'bench-lane/1 claude tools',
      'bench-lane/2 claude tools',
      'bench-lane/2 none none tools',
      'bench-lane/2 none subscription tools',
      'bench-lane/2 claude subscription plain',
      'bench-lane/2 codex api_key plain',
      'bench-lane/2 x subscription tools',
      'bench-lane/2 claude subscription tools ',
    ]) {
      assert.strictEqual(offerRoute(line), undefined, line)
    }
  })

  test("an earlier relay's offer is refused but still names its route", () => {
    assert.strictEqual(outdatedOfferRoute('bench-lane/1 claude tools'), 'claude:tools')
    assert.strictEqual(outdatedOfferRoute('bench-lane/1 codex tools'), 'codex:tools')
    for (const line of [
      'bench-lane/2 claude subscription tools',
      'bench-lane/2 claude tools',
      'bench-lane/3 claude tools',
      'bench-lane/0 claude tools',
      'bench-lane/01 claude tools',
      'bench-lane/1 x tools',
      'bench-lane/1 none tools',
      'bench-lane/1 codex plain',
      'bench-lane/1 claude tools ',
      'bench-lane-x/1 claude tools',
      'bench-provider-status/1 claude tools',
      '',
    ]) {
      assert.strictEqual(outdatedOfferRoute(line), undefined, line)
    }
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
    const other = offers.wait('codex:tools', 'default')
    const codex = fakeOffer(5)
    offers.add('codex:tools', codex)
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
      offers.add('claude:tools', fakeOffer(port))
    }
    const turn = offers.wait('claude:tools', 'default')
    const probe = offers.wait('claude:tools', 'probe')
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
