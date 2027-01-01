import { afterEach, assert, describe, test } from 'vitest'
import { IntakeError } from '#/errors/intake-error.ts'
import { generator } from '#test/support/continuation.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { startLogCapture } from '#test/support/logs.ts'
import { failureRun, keyedFailureRun } from './failure-run.ts'

useSystemClock()

describe('failure-run', () => {
  class TestFailure extends IntakeError {
    readonly code = 'test_failure'
  }

  let capture: ReturnType<typeof startLogCapture> | undefined
  afterEach(() => capture?.stop())

  /** Captures what the process's logger writes from here; an earlier capture of the test stops. */
  function recording() {
    capture?.stop()
    capture = startLogCapture()
    return capture
  }

  test('failureRun writes one failed record per run and one recovered record after it', () => {
    const captured = recording()
    const run = failureRun({ failed: 'match_scan_failed', recovered: 'match_scan_recovered' })
    run.succeeded()
    run.failed({ error: new TestFailure('a') })
    run.failed({ error: new TestFailure('b') })
    run.failed({ error: new TestFailure('c') })
    run.succeeded()
    run.succeeded()
    run.failed({ error: new TestFailure('d') })
    assert.deepEqual(
      captured.records.map((record) => [
        record.level,
        record.event,
        (record.error as { message?: string } | undefined)?.message,
      ]),
      [
        ['warn', 'match_scan_failed', 'a'],
        ['info', 'match_scan_recovered', undefined],
        ['warn', 'match_scan_failed', 'd'],
      ],
    )
  })

  test('keyedFailureRun warns once per failing key and recovers each key on its own success', () => {
    const captured = recording()
    const run = keyedFailureRun({
      failed: 'lot_claim_retrying',
      recovered: 'lot_claim_recovered',
    })
    run.failed('a', { error: new TestFailure('a') })
    run.failed('a', { error: new TestFailure('a again') })
    run.failed('b', { error: new TestFailure('b') })
    // A key that never failed, or another key's success, records nothing for b.
    run.succeeded('c', { stage: 'c' })
    run.succeeded('a', { stage: 'a' })
    run.succeeded('a', { stage: 'a twice' })
    // Work that ended for good is forgotten without a recovery, and warns again if it recurs.
    run.gone('b')
    run.failed('b', { error: new TestFailure('b again') })
    // So is every key left out of those still owed.
    run.failed('c', { error: new TestFailure('c') })
    run.keep(['b'])
    run.succeeded('c', { stage: 'c' })
    run.succeeded('b', { stage: 'b' })
    assert.deepEqual(
      captured.records.map((record) => [
        record.level,
        record.event,
        (record.error as { message?: string } | undefined)?.message ?? record.stage,
      ]),
      [
        ['warn', 'lot_claim_retrying', 'a'],
        ['warn', 'lot_claim_retrying', 'b'],
        ['info', 'lot_claim_recovered', 'a'],
        ['warn', 'lot_claim_retrying', 'b again'],
        ['warn', 'lot_claim_retrying', 'c'],
        ['info', 'lot_claim_recovered', 'b'],
      ],
    )
  })

  test('keyedFailureRun keeps its per-key invariants over seeded random event sequences', () => {
    const KEYS = ['a', 'b', 'c']
    for (let seed = 1; seed <= 200; seed += 1) {
      const random = generator(seed)
      const captured = recording()
      const run = keyedFailureRun({
        failed: 'lot_claim_retrying',
        recovered: 'lot_claim_recovered',
      })
      const failing = new Set<string>()
      const steps: string[] = []
      for (let step = 0; step < 60; step += 1) {
        const before = captured.records.length
        const action = random.pick(['failed', 'succeeded', 'gone'] as const)
        const key = random.pick(KEYS)
        steps.push(`${action}:${key}`)
        const context = `seed ${seed}: ${steps.join(' ')}`
        if (action === 'failed') {
          run.failed(key, { error: new TestFailure(key) })
        } else if (action === 'succeeded') {
          run.succeeded(key, { stage: key })
        } else {
          run.gone(key)
        }
        const written = captured.records.slice(before)
        // A key warns only when it starts failing, and recovers only on its own success.
        const expected =
          action === 'failed' && !failing.has(key)
            ? [['lot_claim_retrying', key]]
            : action === 'succeeded' && failing.has(key)
              ? [['lot_claim_recovered', key]]
              : []
        assert.deepEqual(
          written.map((record) => [
            record.event,
            (record.error as { message?: string } | undefined)?.message ?? record.stage,
          ]),
          expected,
          context,
        )
        if (action === 'failed') {
          failing.add(key)
        } else {
          failing.delete(key)
        }
      }
    }
  })

  test('a run says whether it is failing now', () => {
    recording()
    const run = failureRun({ failed: 'match_scan_failed', recovered: 'match_scan_recovered' })

    assert.isFalse(run.failing)
    run.failed({})
    assert.isTrue(run.failing)
    run.succeeded()
    assert.isFalse(run.failing)
  })
})
