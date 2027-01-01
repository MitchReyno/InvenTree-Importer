import { setTimeout as delay } from 'node:timers/promises'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { StartupGate } from './startup-gate.ts'

useSystemClock()

describe('startup-gate', () => {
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
})
