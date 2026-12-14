// A turn's optional detail I/O computes one deadline and waits on it alone (`journal.ts`,
// `detailDeadline` and `settledBy`): pure values, promises and a held clock.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DETAIL_READ_BUDGET_MS,
  DETAIL_WRITE_BUDGET_MS,
  detailDeadline,
  settledBy,
} from '#/agents/shared-vm/journal.ts'
import { detailClock, ioSettled } from '#test/support/held-clock.ts'
import { testScope } from '#test/support/test-scope.ts'
import { describe } from 'node:test'

describe('journal.detail-deadline', () => {
  test('a detail deadline is the cap after its start, never past any limit', () => {
    const start = 10_000
    assert.equal(detailDeadline(start, DETAIL_WRITE_BUDGET_MS), start + DETAIL_WRITE_BUDGET_MS)
    assert.equal(detailDeadline(start, DETAIL_WRITE_BUDGET_MS, undefined), start + 200)
    assert.equal(detailDeadline(start, DETAIL_WRITE_BUDGET_MS, start + 80), start + 80)
    assert.equal(detailDeadline(start, DETAIL_WRITE_BUDGET_MS, start + 500, start + 40), start + 40)
    assert.equal(detailDeadline(start, DETAIL_READ_BUDGET_MS, start - 1), start - 1, 'spent')
  })

  test('a bounded wait ends at its deadline, keeps only a result that beat it, and arms no timer without time', async (t) => {
    const clock = detailClock(t, testScope(t))
    const never = new Promise<void>(() => {})
    let result: unknown
    const waiting = settledBy(never, clock.now + DETAIL_WRITE_BUDGET_MS)
    void waiting.then((value) => (result = value))
    await clock.armed()
    clock.advance(DETAIL_WRITE_BUDGET_MS - 1)
    await ioSettled()
    assert.equal(result, undefined, 'still waiting one millisecond before the deadline')
    clock.advance(1)
    assert.deepEqual(await waiting, { settled: false })
    assert.deepEqual(clock.delays, [DETAIL_WRITE_BUDGET_MS])

    // A result that arrives after the deadline, before the overdue timer runs, isn't kept.
    let finish = () => {}
    const late = settledBy(new Promise<void>((resolve) => (finish = resolve)), clock.now + 100)
    await clock.armed(2)
    clock.now += 101
    finish()
    assert.deepEqual(await late, { settled: false })

    assert.deepEqual(await settledBy(never, clock.now), { settled: false })
    assert.deepEqual(clock.delays, [DETAIL_WRITE_BUDGET_MS, 100], 'no timer without time')
  })

  test('a pause between sampling the clock and arming the timer never carries the wait past its deadline', async (t) => {
    const clock = detailClock(t, testScope(t))
    const never = new Promise<void>(() => {})
    // Past the deadline by the time the timer is armed: settled at once, the timer cleared.
    // The clock is never advanced here, so a wait that settles did so without its timer.
    let start = clock.now
    clock.stepAfterNextRead(150)
    assert.deepEqual(await settledBy(never, start + 100), { settled: false })
    assert.deepEqual(clock.delays, [100])

    // A fractional budget spent by a sub-millisecond slip: settled at once, not left to the timer.
    start = clock.now
    clock.stepAfterNextRead(0.75)
    assert.deepEqual(await settledBy(never, start + 0.5), { settled: false })
    assert.deepEqual(clock.delays, [100, 0.5])

    // Part of the way there: armed again for what is left, so it ends at the deadline.
    start = clock.now
    let result: unknown
    clock.stepAfterNextRead(30)
    const waiting = settledBy(never, start + 100)
    void waiting.then((value) => (result = value))
    await clock.armed(4)
    assert.deepEqual(clock.delays, [100, 0.5, 100, 70])
    clock.advance(69)
    await ioSettled()
    assert.equal(result, undefined, 'still waiting a millisecond before the deadline')
    clock.advance(1)
    assert.deepEqual(await waiting, { settled: false })
  })

  test('an unbounded wait arms no timer and ends only by its signal', async (t) => {
    const clock = detailClock(t, testScope(t))
    const ended = new AbortController()
    let result: unknown
    const waiting = settledBy(new Promise<void>(() => {}), Infinity, ended.signal)
    void waiting.then((value) => (result = value))
    clock.advance(1_000_000)
    await ioSettled()
    assert.equal(result, undefined, 'still waiting')
    ended.abort()
    assert.deepEqual(await waiting, { settled: false })
    assert.deepEqual(clock.delays, [], 'no timer')
    assert.deepEqual(await settledBy(Promise.resolve(1), Infinity), { settled: true, value: 1 })
  })
})
