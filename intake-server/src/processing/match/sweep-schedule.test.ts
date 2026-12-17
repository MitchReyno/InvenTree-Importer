import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { deferred, runs } from '@invimport/test-kit'
import { captureLogs } from '#test/support/logs.ts'
import type { TestHooks } from '@invimport/test-kit'
import { manualClock, useSystemClock } from '#test/support/clocks.ts'
import type { Clock } from '#/time/clock.ts'
import {
  MATCH_SWEEP_FALLBACK_MS as FALLBACK,
  MATCH_SWEEP_GAP_MS as GAP,
  scheduleSweep,
  type CommitSubscription,
  type SweepPassResult,
} from './sweep-schedule.ts'

useSystemClock()

const QUIET: SweepPassResult = { hurry: false, retryInMs: undefined }

/** Lets the scheduler's promise callbacks run. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

type Attempt = {
  handlers: { notified: () => void; lost: (error: unknown) => void; signal: AbortSignal }
  result: ReturnType<typeof deferred<CommitSubscription>>
  closed: boolean
}

/**
 * A scheduler whose passes and subscribe attempts the test settles by hand. With `earlyMs`, every
 * timer fires that much before its delay, as a truncated `setTimeout` delay can.
 */
function sweepHarness(t: TestHooks, { earlyMs = 0 } = {}) {
  const time = manualClock()
  const clock: Clock = {
    ...time.clock,
    after: (ms, fire) => time.clock.after(Math.max(0, ms - earlyMs), fire),
  }
  const log = captureLogs(t)
  const starts: number[] = []
  const passes: Array<ReturnType<typeof deferred<SweepPassResult>>> = []
  const attempts: Attempt[] = []
  let running: ReturnType<typeof deferred<SweepPassResult>> | undefined

  const sweep = scheduleSweep(
    () => {
      assert.strictEqual(running, undefined, 'a pass started while another ran')
      starts.push(time.clock.now())
      const pass = deferred<SweepPassResult>()
      running = pass
      passes.push(pass)
      return pass.promise
    },
    (handlers) => {
      const attempt: Attempt = { handlers, result: deferred<CommitSubscription>(), closed: false }
      attempts.push(attempt)
      return attempt.result.promise
    },
    clock,
  )

  const pendingAttempt = () =>
    attempts.find((attempt) => attempt.result !== undefined && !settled.has(attempt))
  const settled = new Set<Attempt>()

  return {
    time,
    log,
    sweep,
    starts,
    attempts,
    get running() {
      return running !== undefined
    },
    events: () => log.records.map((record) => record.event),
    /** Ends the running pass with `result`, or with a thrown error. */
    async finish(result: SweepPassResult | Error = QUIET) {
      const pass = running
      assert.ok(pass, 'no pass is running')
      running = undefined
      if (result instanceof Error) {
        pass.reject(result)
      } else {
        pass.resolve(result)
      }
      await flush()
    },
    /** Settles the pending subscribe attempt: listening, or refused. */
    async listen(outcome: 'up' | Error = 'up') {
      const attempt = pendingAttempt()
      assert.ok(attempt, 'no subscribe attempt is pending')
      settled.add(attempt)
      if (outcome === 'up') {
        attempt.result.resolve({
          close: async () => {
            attempt.closed = true
          },
        })
      } else {
        // A refused attempt holds nothing.
        attempt.closed = true
        attempt.result.reject(outcome)
      }
      await flush()
    },
    pendingAttempt,
    /** Attempts not yet settled by the test. */
    outstanding: () => attempts.filter((attempt) => !settled.has(attempt)).length,
    /** The subscription currently held, if any: resolved, not lost and not closed. */
    held: () =>
      attempts.find((attempt) => settled.has(attempt) && attempt.handlers && !attempt.closed),
  }
}

describe('Match sweep schedule', () => {
  test('polls each second until it listens, then catches up and waits for the fallback', async (t) => {
    const h = sweepHarness(t)
    assert.deepEqual(h.starts, [0])
    await h.finish()
    assert.strictEqual(h.time.nextAt(), GAP)
    h.time.advance(GAP)
    assert.deepEqual(h.starts, [0, GAP])
    await h.listen()
    await h.finish()
    // The catch-up pass, a gap after the last start.
    h.time.advance(GAP)
    assert.deepEqual(h.starts, [0, GAP, 2 * GAP])
    await h.finish()
    assert.strictEqual(h.time.nextAt(), 2 * GAP + FALLBACK)
    assert.deepEqual(h.events(), [])
    await h.sweep.stop()
  })

  test('a notification runs a pass, no sooner than a gap after the last start', async (t) => {
    const h = sweepHarness(t)
    await h.listen()
    await h.finish()
    h.time.advance(GAP)
    await h.finish()
    h.time.advance(200)
    h.attempts[0]!.handlers.notified()
    assert.strictEqual(h.time.nextAt(), 2 * GAP)
    h.time.advance(GAP)
    assert.deepEqual(h.starts, [0, GAP, 2 * GAP])
    await h.finish()
    h.time.advance(5000)
    const notifiedAt = h.time.clock.now()
    h.attempts[0]!.handlers.notified()
    h.time.advance(0)
    assert.deepEqual(h.starts, [0, GAP, 2 * GAP, notifiedAt])
    await h.finish()
    await h.sweep.stop()
  })

  test('a notification during a pass runs one more pass after it, and only one', async (t) => {
    const h = sweepHarness(t)
    await h.listen()
    h.attempts[0]!.handlers.notified()
    h.attempts[0]!.handlers.notified()
    h.time.advance(1500)
    await h.finish()
    h.time.advance(0)
    assert.deepEqual(h.starts, [0, 1500])
    await h.finish()
    assert.strictEqual(h.time.nextAt(), 1500 + FALLBACK)
    await h.sweep.stop()
  })

  test('a due retry brings the next pass forward, and a full page or failed pass runs it at the gap', async (t) => {
    const h = sweepHarness(t)
    await h.listen()
    await h.finish()
    h.time.advance(GAP)
    await h.finish({ hurry: false, retryInMs: 4000 })
    assert.strictEqual(h.time.nextAt(), GAP + 4000)
    h.time.advance(4000)
    await h.finish({ hurry: false, retryInMs: 0 })
    assert.strictEqual(h.time.nextAt(), GAP + 4000 + GAP)
    h.time.advance(GAP)
    await h.finish({ hurry: true, retryInMs: undefined })
    assert.strictEqual(h.time.nextAt(), GAP + 4000 + 2 * GAP)
    h.time.advance(GAP)
    await h.finish(new Error('pass escaped'))
    assert.strictEqual(h.time.nextAt(), GAP + 4000 + 3 * GAP)
    await h.sweep.stop()
  })

  test('losing the listener logs once, polls each second, listens again at the fallback and logs recovery', async (t) => {
    const h = sweepHarness(t)
    await h.listen()
    await h.finish()
    h.time.advance(GAP)
    await h.finish()
    h.attempts[0]!.handlers.lost(new Error('connection lost'))
    assert.deepEqual(h.events(), ['match_listen_failed'])
    // Polling: a pass each gap, and no new attempt before the fallback.
    for (let second = 0; second < 14; second += 1) {
      h.time.advance(GAP)
      await h.finish()
    }
    assert.strictEqual(h.attempts.length, 1)
    h.time.advance(GAP)
    await h.finish()
    assert.strictEqual(h.attempts.length, 2)
    await h.listen(new Error('still down'))
    assert.deepEqual(h.events(), ['match_listen_failed'])
    for (let second = 0; second < 15; second += 1) {
      h.time.advance(GAP)
      await h.finish()
    }
    assert.strictEqual(h.attempts.length, 3)
    await h.listen()
    assert.deepEqual(h.events(), ['match_listen_failed', 'match_listen_recovered'])
    const before = h.starts.length
    h.time.advance(GAP)
    assert.strictEqual(h.starts.length, before + 1, 'recovery runs a catch-up pass')
    await h.finish()
    assert.strictEqual(h.time.nextAt(), h.starts.at(-1)! + FALLBACK)
    await h.sweep.stop()
  })

  test('a timer that fires early waits out the rest of the gap', async (t) => {
    const h = sweepHarness(t, { earlyMs: 0.5 })
    await h.finish()
    h.time.advance(GAP - 0.5)
    assert.deepEqual(h.starts, [0], 'no pass before the gap')
    h.time.advance(0.5)
    assert.deepEqual(h.starts, [0, GAP])
    await h.finish()
    await h.listen()
    await h.sweep.stop()
  })

  test('a refused first listen is a failure, and the sweep keeps polling', async (t) => {
    const h = sweepHarness(t)
    await h.listen(new Error('LISTEN refused'))
    assert.deepEqual(h.events(), ['match_listen_failed'])
    await h.finish()
    h.time.advance(GAP)
    assert.strictEqual(h.starts.length, 2)
    await h.finish()
    await h.sweep.stop()
  })

  test('stop waits for the running pass and the subscribe attempt, and closes what it got', async (t) => {
    const h = sweepHarness(t)
    let stopped = false
    const stopping = h.sweep.stop().then(() => {
      stopped = true
    })
    await flush()
    assert.strictEqual(stopped, false)
    assert.strictEqual(h.attempts[0]!.handlers.signal.aborted, true, 'stop aborts the attempt')
    await h.listen()
    assert.strictEqual(stopped, false)
    await h.finish()
    await stopping
    assert.strictEqual(h.attempts[0]!.closed, true)
    h.time.advance(10 * FALLBACK)
    assert.deepEqual(h.starts, [0])
  })

  test('a listen that succeeds after stop is closed and logs no recovery', async (t) => {
    const h = sweepHarness(t)
    await h.listen(new Error('LISTEN refused'))
    await h.finish()
    for (let second = 0; second < 15; second += 1) {
      h.time.advance(GAP)
      await h.finish()
    }
    assert.strictEqual(h.attempts.length, 2)
    const stopping = h.sweep.stop()
    await h.listen()
    await stopping
    assert.strictEqual(h.attempts[1]!.closed, true)
    assert.deepEqual(h.events(), ['match_listen_failed'])
  })

  test('stop closes a held subscription and ignores its later loss', async (t) => {
    const h = sweepHarness(t)
    await h.listen()
    await h.finish()
    await h.sweep.stop()
    assert.strictEqual(h.attempts[0]!.closed, true)
    h.attempts[0]!.handlers.lost(new Error('closed'))
    h.attempts[0]!.handlers.notified()
    h.time.advance(10 * FALLBACK)
    assert.deepEqual(h.starts, [0])
    assert.deepEqual(h.events(), [])
  })

  test('a seeded sequence of passes, notifications and listener changes keeps the schedule rules', async (t) => {
    const sequences = runs('intake/match-sweep-schedule')
    for (let seed = 1; seed <= sequences; seed += 1) {
      await scheduleSequence(t, seed)
    }
  })
})

/**
 * Checks after every step: one pass at a time, starts a gap apart, a pass by the deadline each
 * pass end and notification owes, one subscribe attempt at a time, and failure and recovery
 * records alternating. At the end, stop leaves no pass, timer or subscription behind.
 */
async function scheduleSequence(t: TestHooks, seed: number) {
  let state = seed
  const random = () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return state / 4294967296
  }
  const h = sweepHarness(t)
  const steps: string[] = []
  const fail = (message: string): never =>
    assert.fail(`${message}\nseed ${seed}, steps: ${steps.join(', ')}`)

  // The latest time by which a pass must start, and the start count when it was owed.
  let owed: { by: number; after: number } | undefined
  let listening: 'pending' | 'up' | 'down' = 'pending'
  const owe = (by: number) => {
    if (!owed || by < owed.by) {
      owed = { by, after: h.starts.length }
    }
  }
  const lastStart = () => h.starts.at(-1) ?? Number.NEGATIVE_INFINITY
  const gapFrom = (now: number) => Math.max(now, lastStart() + GAP)

  const check = () => {
    const now = h.time.clock.now()
    for (let index = 1; index < h.starts.length; index += 1) {
      if (h.starts[index]! - h.starts[index - 1]! < GAP) {
        fail(`passes started ${h.starts[index]! - h.starts[index - 1]!} ms apart`)
      }
    }
    if (owed && h.starts.length > owed.after) {
      owed = undefined
    }
    if (owed && !h.running && now > owed.by) {
      fail(`a pass owed by ${owed.by} had not started at ${now}`)
    }
    if (h.outstanding() > 1) {
      fail('two subscribe attempts at once')
    }
    const events = h.events()
    events.forEach((event, index) => {
      const expected = index % 2 === 0 ? 'match_listen_failed' : 'match_listen_recovered'
      if (event !== expected) {
        fail(`log records out of order: ${events.join(', ')}`)
      }
    })
    if (!h.running && h.time.nextAt() === undefined) {
      fail('idle with no pass scheduled')
    }
  }

  if (h.starts.length !== 1) {
    fail('the first pass did not start at once')
  }
  check()
  for (let step = 0; step < 60; step += 1) {
    const roll = random()
    const now = h.time.clock.now()
    if (roll < 0.3 && h.running) {
      const kind = random()
      const result: SweepPassResult | Error =
        kind < 0.5
          ? QUIET
          : kind < 0.65
            ? { hurry: true, retryInMs: undefined }
            : kind < 0.8
              ? new Error('pass escaped')
              : { hurry: false, retryInMs: Math.floor(random() * 3 * FALLBACK) }
      steps.push(
        `finish ${result instanceof Error ? 'thrown' : `${result.hurry ? 'hurry' : 'calm'}/${result.retryInMs ?? '-'}`}`,
      )
      // A wake owed while the pass ran (a notification, or a deadline that passed) is met by the
      // pass that starts a gap after this one.
      const owedDuring = owed !== undefined && owed.by <= now ? owed : undefined
      const notifiedDuring = owed !== undefined && owed.by === Number.POSITIVE_INFINITY
      await h.finish(result)
      if (owedDuring || notifiedDuring) {
        owed = { by: gapFrom(now), after: owed!.after }
      }
      if (listening !== 'up' || result instanceof Error || result.hurry) {
        owe(gapFrom(now))
      } else {
        owe(gapFrom(Math.min(now + FALLBACK, now + (result.retryInMs ?? Infinity))))
      }
    } else if (roll < 0.55) {
      const ms = Math.floor(random() * 3 * GAP)
      steps.push(`advance ${ms}`)
      h.time.advance(ms)
    } else if (roll < 0.75 && h.held() && listening === 'up') {
      steps.push('notify')
      h.held()!.handlers.notified()
      if (h.running) {
        // Owed once the running pass ends.
        owed ??= { by: Number.POSITIVE_INFINITY, after: h.starts.length }
      } else {
        owe(gapFrom(now))
      }
    } else if (roll < 0.85 && h.pendingAttempt()) {
      const up = random() < 0.6
      steps.push(up ? 'listen up' : 'listen refused')
      await h.listen(up ? 'up' : new Error('LISTEN refused'))
      listening = up ? 'up' : 'down'
      if (h.running) {
        owed ??= { by: Number.POSITIVE_INFINITY, after: h.starts.length }
      } else {
        owe(gapFrom(now))
      }
    } else if (roll < 0.9 && h.held() && listening === 'up') {
      steps.push('lose listener')
      const held = h.held()!
      held.closed = true
      held.handlers.lost(new Error('connection lost'))
      listening = 'down'
      if (!h.running) {
        owe(gapFrom(now))
      }
    } else {
      continue
    }
    check()
  }

  steps.push('stop')
  const stopping = h.sweep.stop()
  if (h.pendingAttempt()) {
    await h.listen('up')
  }
  if (h.running) {
    await h.finish()
  }
  await stopping
  const starts = h.starts.length
  h.time.advance(10 * FALLBACK)
  if (h.starts.length !== starts) {
    fail('a pass started after stop')
  }
  if (h.time.nextAt() !== undefined) {
    fail('a timer is left after stop')
  }
  if (h.held()) {
    fail('a subscription is left open after stop')
  }
}
