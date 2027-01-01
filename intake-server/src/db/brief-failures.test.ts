import { assert, describe, expect, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { briefFailures, isBriefDatabaseFailure } from './brief-failures.ts'

// The agent sessions spec's limits, stated here so changing the code's fails.
const LASTING_FAILURES = 5
const LASTING_FAILURE_MS = 60_000

const EVENTS = { failed: 'reads_retrying', recovered: 'reads_recovered' }

function coded(code: string) {
  return Object.assign(new Error('database said no'), { code })
}

const timeout = () => Promise.reject(coded('57014'))

describe('brief-failures', () => {
  test('a timeout, a lost connection and a conflict are brief', () => {
    for (const error of [
      ...['57014', '08006', '57P01', '53300', '40P01', '55P03', 'ECONNRESET'].map(coded),
      new Error('timeout exceeded when trying to connect'),
      new Error('Connection terminated unexpectedly'),
      new Error('Client has encountered a connection error and is not queryable'),
    ]) {
      assert.isTrue(isBriefDatabaseFailure(error), String(error))
    }
  })

  test('a refused login, a missing privilege and an unknown commit are not', () => {
    for (const error of [
      ...['28P01', '42501', '40003', '57P04', '23505', 'XX000'].map(coded),
      new Error('Connection terminated by policy'),
      '57014',
      undefined,
    ]) {
      assert.isFalse(isBriefDatabaseFailure(error), String(error))
    }
  })

  test('a brief failure answers undefined, and its run is logged once at each end', async (t) => {
    useClock(t, manualClock().clock)
    const logs = captureLogs(t)
    const reads = briefFailures(EVENTS, { attempt_id: 'attempt-1' })
    assert.strictEqual(await reads.attempt(async () => 'first'), 'first')
    assert.isUndefined(await reads.attempt(timeout))
    assert.isUndefined(await reads.attempt(timeout))
    assert.strictEqual(await reads.attempt(async () => 'second'), 'second')
    assert.deepEqual(
      logs.records.map(({ level, event, attempt_id }) => [level, event, attempt_id]),
      [
        ['warn', 'reads_retrying', 'attempt-1'],
        ['info', 'reads_recovered', 'attempt-1'],
      ],
    )
  })

  test('any other failure is thrown at once', async (t) => {
    useClock(t, manualClock().clock)
    const denied = coded('42501')
    await expect(briefFailures(EVENTS).attempt(() => Promise.reject(denied))).rejects.toBe(denied)
  })

  test('failures last only when there are enough of them over long enough', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    captureLogs(t)

    // Many at once, then few far apart: neither lasts.
    const quick = briefFailures(EVENTS)
    for (let failure = 0; failure < LASTING_FAILURES * 3; failure += 1) {
      assert.isUndefined(await quick.attempt(timeout))
    }
    const slow = briefFailures(EVENTS)
    for (let failure = 1; failure < LASTING_FAILURES; failure += 1) {
      assert.isUndefined(await slow.attempt(timeout))
      time.advance(LASTING_FAILURE_MS)
    }
    await expect(slow.attempt(timeout)).rejects.toMatchObject({ code: '57014' })

    // The time counts from the first failure since the last success.
    time.advance(LASTING_FAILURE_MS - 1)
    await quick.attempt(async () => 'read')
    for (let failure = 0; failure < LASTING_FAILURES; failure += 1) {
      assert.isUndefined(await quick.attempt(timeout))
    }
    time.advance(LASTING_FAILURE_MS - 1)
    assert.isUndefined(await quick.attempt(timeout))
    time.advance(1)
    await expect(quick.attempt(timeout)).rejects.toMatchObject({ code: '57014' })
  })
})
